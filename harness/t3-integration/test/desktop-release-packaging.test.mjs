import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { readFileSync, realpathSync } from "node:fs";
import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ASSET_HASH_FILE, bundledAssetHashes, resolveRuntimePaths } from "../../rubato-pi/src/runtime-paths.mjs";
import { createPromptFixture, promptSourceRoot } from "../../rubato-pi/test/helpers/prompt-fixture.mjs";
import { LEAD_PIECES, TEAMMATE_PIECES, WORKER_PIECES } from "../agy-lead.mjs";

import {
  buildPromptsInto,
  dedupeSubNodeModules,
  findStrippedImportTargets,
  parseTarget,
  pruneStagedNodeModules,
  shouldStripPath,
  stageRubatoBundle,
} from "../packaging/stage-rubato-bundle.mjs";
import {
  createRubatoBuilderConfig,
  resolveSigningOptions,
  RUBATO_APP_ID,
  RUBATO_PRODUCT_NAME,
  RUBATO_PUBLISH_CONFIG,
} from "../packaging/electron-builder.rubato.mjs";
import { callAssets, CALL_VENDOR, verifyCallAsset } from "../packaging/call-runtime.mjs";
import { verifyDesktopPackage } from "../packaging/verify-desktop-package.mjs";
import {
  applyRubatoBuiltClientIcons,
  buildDesktopRelease,
  normalizeAsarHeaderLinks,
  serverAsarOrder,
  sanitizeBuilderEnv,
  stampReleasePackageJsons,
  wslRuntimeResources,
} from "../packaging/build-desktop-release.mjs";
import {
  desktopReleaseEdits,
  desktopReleaseOverlays,
  desktopReleaseTargetHashes,
} from "../desktop-release-edits.mjs";
import {
  WINDOWS_PACK_MOUNTS, windowsPackFile,
  BUNDLE_ARCHIVE_FILENAME,
  BUNDLE_ARCHIVE_MANIFEST,
  packBundleArchive, packWindowsBundleV2,
} from "../../rubato-pi/src/bundle-archive.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const INTEGRATION_DIR = path.resolve(HERE, "..");
const REPO_ROOT = path.resolve(INTEGRATION_DIR, "../..");
const WORKFLOW_PATH = path.join(REPO_ROOT, ".github/workflows/desktop-release.yml");

function makeMinimalAsar(filesTree) {
  const jsonBuf = Buffer.from(JSON.stringify({ files: filesTree }), "utf8");
  const pad = (4 - (jsonBuf.length % 4)) % 4;
  const headerPayloadSize = 4 + jsonBuf.length + pad;
  const headerPickleSize = 4 + headerPayloadSize;
  const buf = Buffer.alloc(16 + jsonBuf.length + pad);
  buf.writeUInt32LE(4, 0);
  buf.writeUInt32LE(headerPickleSize, 4);
  buf.writeUInt32LE(headerPayloadSize, 8);
  buf.writeUInt32LE(jsonBuf.length, 12);
  jsonBuf.copy(buf, 16);
  return buf;
}

const EXPECTED_SPLASH_ICON_SHA = createHash("sha256")
  .update(readFileSync(path.join(REPO_ROOT, "harness/t3-integration/assets/web/apple-touch-icon.png")))
  .digest("hex");

const FAKE_BACKEND_ASAR = makeMinimalAsar({
  apps: {
    files: {
      server: {
        files: {
          dist: {
            files: {
              "bin.mjs": { size: 0, offset: "0" },
              client: {
                files: {
                  "index.html": { size: 0, offset: "0" },
                  "apple-touch-icon.png": {
                    size: 16,
                    offset: "0",
                    integrity: { algorithm: "SHA256", hash: EXPECTED_SPLASH_ICON_SHA },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
});

async function fakeCallRuntime(scratch, target) {
  const dir = path.join(scratch, `runtime-${target}`);
  for (const { binary } of callAssets[target]) {
    const file = path.join(dir, binary);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, `${target}:${binary}`, { mode: 0o755 });
    await writeFile(path.join(path.dirname(file), "LICENSE"), "license");
  }
  return dir;
}

async function makeFakeEngine(engineDir) {
  await mkdir(path.join(engineDir, "node_modules/native-pkg/prebuilds/darwin-arm64"), { recursive: true });
  await mkdir(path.join(engineDir, "node_modules/native-pkg/prebuilds/win32-x64"), { recursive: true });
  await mkdir(path.join(engineDir, "node_modules/native-pkg/prebuilds/linux-x64"), { recursive: true });
  await mkdir(path.join(engineDir, "node_modules/native-pkg/prebuilds/darwin-x64"), { recursive: true });
  await mkdir(path.join(engineDir, "node_modules/some-pkg/test"), { recursive: true });
  await writeFile(path.join(engineDir, "rubato-install.json"), JSON.stringify({ state: "ready" }));
  await writeFile(path.join(engineDir, "index.mjs"), "export const ok = true;\n");
  await writeFile(path.join(engineDir, "index.mjs.map"), '{"version":3}');
  await writeFile(path.join(engineDir, "node_modules/native-pkg/prebuilds/darwin-arm64/native.node"), "mac-arm64");
  await writeFile(path.join(engineDir, "node_modules/native-pkg/prebuilds/win32-x64/native.node"), "win-x64");
  await writeFile(path.join(engineDir, "node_modules/native-pkg/prebuilds/linux-x64/native.node"), "linux-x64");
  await writeFile(path.join(engineDir, "node_modules/native-pkg/prebuilds/darwin-x64/native.node"), "mac-x64");
  await writeFile(path.join(engineDir, "node_modules/some-pkg/test/unit.test.js"), "test()");
  await writeFile(path.join(engineDir, "node_modules/some-pkg/extra.dll"), "win-dll");
  await writeFile(path.join(engineDir, "node_modules/some-pkg/extra.dylib"), "mac-dylib");
}

test("stage-rubato-bundle: parseTarget and shouldStripPath enforce platform stripping", () => {
  assert.deepEqual(parseTarget("darwin-arm64"), { platform: "darwin", arch: "arm64", key: "darwin-arm64" });
  assert.deepEqual(parseTarget("mac-arm64"), { platform: "darwin", arch: "arm64", key: "darwin-arm64" });
  assert.deepEqual(parseTarget("win-x64"), { platform: "win32", arch: "x64", key: "win32-x64" });
  assert.throws(() => parseTarget("linux-x64"), /Unsupported target/);

  // Source maps and tests always stripped
  assert.equal(shouldStripPath("engine/index.js.map", "darwin", "arm64"), true);
  assert.equal(shouldStripPath("harness/pi-server/test/foo.mjs", "darwin", "arm64"), true);
  assert.equal(shouldStripPath("harness/pi-server/src/foo.test.mjs", "win32", "x64"), true);
  assert.equal(shouldStripPath("harness/prompts/evals/run.mjs", "darwin", "arm64"), true);
  assert.equal(shouldStripPath("harness/companion/call-agent/node_modules/openai/resources/evals/evals.mjs", "darwin", "arm64"), false);

  // Inside node_modules: strip docs/tests/READMEs and native tsc compiler, keep licenses and evals
  assert.equal(shouldStripPath("harness/companion/call-agent/node_modules/@typescript/typescript-darwin-arm64/lib/tsc", "darwin", "arm64"), true);
  assert.equal(shouldStripPath("node_modules/some-pkg/README.md", "darwin", "arm64"), true);
  assert.equal(shouldStripPath("node_modules/some-pkg/docs/guide.js", "darwin", "arm64"), true);
  assert.equal(shouldStripPath("node_modules/some-pkg/LICENSE.md", "darwin", "arm64"), false);
  // Folder names count only directly under a package root: yaml keeps runtime code in dist/doc/
  assert.equal(shouldStripPath("engine/pi/node_modules/yaml/dist/doc/directives.js", "darwin", "arm64"), false);
  assert.equal(shouldStripPath("node_modules/@scope/pkg/lib/test/runtime.js", "darwin", "arm64"), false);
  assert.equal(shouldStripPath("node_modules/@scope/pkg/examples/demo.js", "darwin", "arm64"), true);
  assert.equal(shouldStripPath("node_modules/a/node_modules/b/test/x.js", "darwin", "arm64"), true);
  assert.equal(shouldStripPath("node_modules/a/node_modules/b/dist/test/x.js", "darwin", "arm64"), false);

  // Prebuilds & native binaries stripped for wrong platform/arch, kept for target
  assert.equal(shouldStripPath("engine/node_modules/x/prebuilds/darwin-arm64/x.node", "darwin", "arm64"), false);
  assert.equal(shouldStripPath("engine/node_modules/x/prebuilds/darwin-arm64+x64/x.node", "darwin", "arm64"), false);
  assert.equal(shouldStripPath("engine/node_modules/x/prebuilds/darwin-x64/x.node", "darwin", "arm64"), true);
  assert.equal(shouldStripPath("engine/node_modules/x/prebuilds/win32-x64/x.node", "darwin", "arm64"), true);
  assert.equal(shouldStripPath("engine/node_modules/x/prebuilds/win32-x64/x.node", "win32", "x64"), false);
  assert.equal(shouldStripPath("engine/node_modules/x/prebuilds/darwin-arm64/x.node", "win32", "x64"), true);
  assert.equal(shouldStripPath("engine/foo.dll", "darwin", "arm64"), true);
  assert.equal(shouldStripPath("engine/foo.dylib", "win32", "x64"), true);
  assert.equal(shouldStripPath("engine/foo.dylib", "darwin", "arm64"), false);
});

test("stage-rubato-bundle: dedupeSubNodeModules removes identical root versions while keeping patched, mismatched, or nested packages", async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), "rubato-dedupe-test-"));
  try {
    const writePkg = async (rel, name, version) => {
      const dir = path.join(scratch, rel);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, "package.json"), JSON.stringify({ name, version }));
      await writeFile(path.join(dir, "index.js"), "export default 1;\n");
    };
    await writePkg("node_modules/same-pkg", "same-pkg", "1.0.0");
    await writePkg("node_modules/diff-pkg", "diff-pkg", "2.0.0");
    await writePkg("node_modules/nested-pkg", "nested-pkg", "1.0.0");
    await writePkg("node_modules/@earendil-works/pi-server", "@earendil-works/pi-server", "1.0.1");

    await writePkg("harness/pi-server/node_modules/same-pkg", "same-pkg", "1.0.0");
    await writePkg("harness/pi-server/node_modules/diff-pkg", "diff-pkg", "1.9.0");
    await writePkg("harness/pi-server/node_modules/nested-pkg", "nested-pkg", "1.0.0");
    await writePkg("harness/pi-server/node_modules/nested-pkg/node_modules/inner", "inner", "0.1.0");
    await writePkg("harness/pi-server/node_modules/@earendil-works/pi-server", "@earendil-works/pi-server", "1.0.1");

    const res = await dedupeSubNodeModules(scratch);
    assert.equal(res.packages, 1);
    assert.equal(existsSync(path.join(scratch, "harness/pi-server/node_modules/same-pkg")), false);
    assert.equal(existsSync(path.join(scratch, "harness/pi-server/node_modules/diff-pkg")), true);
    assert.equal(existsSync(path.join(scratch, "harness/pi-server/node_modules/nested-pkg")), true);
    assert.equal(existsSync(path.join(scratch, "harness/pi-server/node_modules/@earendil-works/pi-server")), true);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test("stage-rubato-bundle: dedupeSubNodeModules deduplicates engine/pi/node_modules while protecting @earendil-works and sub-only deps", async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), "rubato-dedupe-engine-test-"));
  try {
    const writePkg = async (rel, name, version, dependencies = undefined) => {
      const dir = path.join(scratch, rel);
      await mkdir(dir, { recursive: true });
      await writeFile(
        path.join(dir, "package.json"),
        JSON.stringify({ name, version, ...(dependencies ? { dependencies } : {}) }),
      );
      await writeFile(path.join(dir, "index.js"), "export default 1;\n");
    };
    await writePkg("node_modules/shared-sdk", "shared-sdk", "2.0.0", { "shared-dep": "1.0.0" });
    await writePkg("node_modules/shared-dep", "shared-dep", "1.0.0");
    await writePkg("node_modules/needs-sub-only", "needs-sub-only", "1.0.0", { "sub-only-dep": "1.0.0" });
    await writePkg("node_modules/chain-a", "chain-a", "1.0.0", { "chain-b": "1.0.0" });
    await writePkg("node_modules/chain-b", "chain-b", "1.0.0", { "chain-c": "1.0.0" });
    await writePkg("node_modules/chain-c", "chain-c", "2.0.0");
    await writePkg("node_modules/root-nested", "root-nested", "1.0.0");
    await writePkg("node_modules/root-nested/node_modules/inner", "inner", "2.0.0");
    await writePkg("node_modules/@earendil-works/pi-ai", "@earendil-works/pi-ai", "1.0.1");

    await writePkg("engine/pi/node_modules/shared-sdk", "shared-sdk", "2.0.0", { "shared-dep": "1.0.0" });
    await writePkg("engine/pi/node_modules/shared-dep", "shared-dep", "1.0.0");
    await writePkg("engine/pi/node_modules/needs-sub-only", "needs-sub-only", "1.0.0", { "sub-only-dep": "1.0.0" });
    await writePkg("engine/pi/node_modules/sub-only-dep", "sub-only-dep", "1.0.0");
    await writePkg("engine/pi/node_modules/chain-a", "chain-a", "1.0.0", { "chain-b": "1.0.0" });
    await writePkg("engine/pi/node_modules/chain-b", "chain-b", "1.0.0", { "chain-c": "1.0.0" });
    await writePkg("engine/pi/node_modules/chain-c", "chain-c", "1.0.0");
    await writePkg("engine/pi/node_modules/root-nested", "root-nested", "1.0.0");
    await writePkg("engine/pi/node_modules/@earendil-works/pi-ai", "@earendil-works/pi-ai", "1.0.1");

    const res = await dedupeSubNodeModules(scratch);
    assert.equal(res.packages, 2);
    assert.equal(existsSync(path.join(scratch, "engine/pi/node_modules/shared-sdk")), false);
    assert.equal(existsSync(path.join(scratch, "engine/pi/node_modules/shared-dep")), false);
    assert.equal(existsSync(path.join(scratch, "engine/pi/node_modules/needs-sub-only")), true);
    // 3-level transitive mismatch (chain-a@1 -> chain-b@1 -> chain-c@1 vs root chain-c@2) keeps whole chain.
    assert.equal(existsSync(path.join(scratch, "engine/pi/node_modules/chain-a")), true);
    assert.equal(existsSync(path.join(scratch, "engine/pi/node_modules/chain-b")), true);
    assert.equal(existsSync(path.join(scratch, "engine/pi/node_modules/chain-c")), true);
    // Root package with nested node_modules is never hoisted onto.
    assert.equal(existsSync(path.join(scratch, "engine/pi/node_modules/root-nested")), true);
    assert.equal(existsSync(path.join(scratch, "engine/pi/node_modules/@earendil-works/pi-ai")), true);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test("build-desktop-release & verify: brands apps/server/dist/client icons and requires dist/client/index.html on macOS & Windows", async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), "rubato-client-icon-test-"));
  try {
    const fakeT3 = path.join(scratch, "t3");
    const clientDir = path.join(fakeT3, "apps/server/dist/client");
    await mkdir(clientDir, { recursive: true });
    await writeFile(path.join(clientDir, "apple-touch-icon.png"), Buffer.from("upstream-dev-icon"));
    await applyRubatoBuiltClientIcons(REPO_ROOT, fakeT3);

    const expectedIcon = await readFile(
      path.join(REPO_ROOT, "harness/t3-integration/assets/web/apple-touch-icon.png"),
    );
    const actualIcon = await readFile(path.join(clientDir, "apple-touch-icon.png"));
    assert.equal(Buffer.compare(actualIcon, expectedIcon), 0);

    // Verify missing dist/client/index.html and bad icon hash fail on both macOS and Windows.
    const fakeEngine = path.join(scratch, "fake-engine");
    await makeFakeEngine(fakeEngine);
    const missingClientAsar = makeMinimalAsar({
      apps: { files: { server: { files: { dist: { files: { "bin.mjs": { size: 0, offset: "0" } } } } } } },
    });
    const wrongIconAsar = makeMinimalAsar({
      apps: {
        files: {
          server: {
            files: {
              dist: {
                files: {
                  "bin.mjs": { size: 0, offset: "0" },
                  client: {
                    files: {
                      "index.html": { size: 0, offset: "0" },
                      "apple-touch-icon.png": {
                        size: 16,
                        offset: "0",
                        integrity: { algorithm: "SHA256", hash: "0".repeat(64) },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    const macApp = path.join(scratch, "Rubato.app");
    const macRes = path.join(macApp, "Contents/Resources");
    await mkdir(macRes, { recursive: true });
    await writeFile(
      path.join(macApp, "Contents/Info.plist"),
      `<plist><dict><key>CFBundleIdentifier</key><string>app.rubato.t3</string><key>CFBundleName</key><string>Rubato</string><key>CFBundleShortVersionString</key><string>0.2.0</string></dict></plist>`,
    );
    await writeFile(path.join(macRes, "app-update.yml"), "provider: github\nowner: keepitmello\nrepo: Rubato\n");
    await stageRubatoBundle({
      outputDir: path.join(macRes, "rubato"),
      target: "darwin-arm64",
      callRuntimeDir: await fakeCallRuntime(scratch, "darwin-arm64"),
      version: "0.2.0",
      repoRoot: REPO_ROOT,
      engineDir: fakeEngine,
    });
    await writeFile(path.join(macRes, "app.asar"), missingClientAsar);
    const macMissing = await verifyDesktopPackage({ appPath: macApp, target: "darwin-arm64" });
    assert.equal(macMissing.ok, false);
    assert.ok(macMissing.errors.some((e) => e.includes("apps/server/dist/client/index.html")));

    await writeFile(path.join(macRes, "app.asar"), wrongIconAsar);
    const macBadIcon = await verifyDesktopPackage({ appPath: macApp, target: "darwin-arm64" });
    assert.equal(macBadIcon.ok, false);
    assert.ok(macBadIcon.errors.some((e) => e.includes("does not match Rubato icon")));

    const hashlessIconAsar = makeMinimalAsar({
      apps: {
        files: {
          server: {
            files: {
              dist: {
                files: {
                  "bin.mjs": { size: 0, offset: "0" },
                  client: {
                    files: {
                      "index.html": { size: 0, offset: "0" },
                      "apple-touch-icon.png": { size: 0, offset: "0" },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    await writeFile(path.join(macRes, "app.asar"), hashlessIconAsar);
    const macHashless = await verifyDesktopPackage({ appPath: macApp, target: "darwin-arm64" });
    assert.equal(macHashless.ok, false);
    assert.ok(macHashless.errors.some((e) => e.includes("missing ASAR integrity hash")));

    const winApp = path.join(scratch, "win-unpacked");
    const winRes = path.join(winApp, "resources");
    await mkdir(winRes, { recursive: true });
    await writeFile(path.join(winApp, "Rubato.exe"), "exe");
    await writeFile(path.join(winRes, "app-update.yml"), "provider: github\nowner: keepitmello\nrepo: Rubato\n");
    await stageRubatoBundle({
      outputDir: path.join(winRes, "rubato"),
      target: "win32-x64",
      version: "0.2.0",
      repoRoot: REPO_ROOT,
      engineDir: fakeEngine,
    });
    await writeFile(path.join(winRes, "server.asar"), missingClientAsar);
    const winMissing = await verifyDesktopPackage({ appPath: winApp, target: "win32-x64" });
    assert.equal(winMissing.ok, false);
    assert.ok(winMissing.errors.some((e) => e.includes("apps/server/dist/client/index.html")));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test("electron-builder.rubato: macOS files exclude duplicate apps/web/dist (served from apps/server/dist/client)", () => {
  const config = createRubatoBuilderConfig({
    target: "darwin-arm64",
    stagedRubatoDir: "/tmp/staged-rubato",
    repoRoot: REPO_ROOT,
  });
  assert.ok(config.files.includes("apps/server/dist/**/*"));
  assert.equal(config.files.includes("apps/web/dist/**/*"), false);
});

test("packaged role prompts match the shell build and the ACP fragment order", async (t) => {
  const dest = await mkdtemp(path.join(tmpdir(), "rb-packaged-prompts-"));
  t.after(() => rm(dest, { recursive: true, force: true }));
  const shell = process.platform === "win32" ? null : createPromptFixture();
  if (shell) t.after(() => shell.dispose());
  await buildPromptsInto(promptSourceRoot, dest);
  for (const [role, parts] of [["lead", LEAD_PIECES], ["teammate", TEAMMATE_PIECES], ["agent", WORKER_PIECES]]) {
    const file = `${role}.pi.md`;
    const packaged = await readFile(path.join(dest, file), "utf8");
    assert.equal(parts.includes("delivery.pi.md"), role === "lead", `${role}: delivery belongs only to the lead`);
    const fragments = await Promise.all(parts.map(part => readFile(path.join(promptSourceRoot, part), "utf8")));
    assert.ok(packaged.endsWith(fragments.map(text => `${text}\n`).join("")), `${role} must match the ACP role order`);
    if (shell) assert.equal(packaged, shell.read(file), `${role} must match build.sh byte for byte`);
  }
});

test("stage-rubato-bundle: stages full Resources/rubato layout for desktop and WSL", async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), "rubato-stage-test-"));
  try {
    const fakeEngine = path.join(scratch, "fake-engine");
    await makeFakeEngine(fakeEngine);

    for (const target of ["darwin-arm64", "win32-x64", "wsl-x64"]) {
      const outDir = path.join(scratch, `staged-${target}`);
      const res = await stageRubatoBundle({
        outputDir: outDir,
        callRuntimeDir: await fakeCallRuntime(scratch, target),
        target,
        version: "0.2.0",
        commit: "abc1234",
        t3Commit: "def5678",
        repoRoot: REPO_ROOT,
        engineDir: fakeEngine,
      });

      const bundle = JSON.parse(await readFile(path.join(outDir, "bundle.json"), "utf8"));
      assert.equal(bundle.version, "0.2.0");
      assert.equal(bundle.commit, "abc1234");
      assert.equal(bundle.t3Commit, "def5678");
      const nativeTarget = target === "wsl-x64" ? "linux-x64" : target;
      assert.equal(bundle.platform, nativeTarget.split("-")[0]);
      const harness = path.join(outDir, "harness");
      const hashes = path.join(harness, ASSET_HASH_FILE);
      if (bundle.platform === "win32") assert.deepEqual(JSON.parse(await readFile(hashes, "utf8")), await bundledAssetHashes(harness));
      else assert.equal(existsSync(hashes), false);
      assert.equal(CALL_VENDOR, "harness/companion/call-agent/vendor");
      const files = [target === "win32-x64" ? "livekit/livekit-server.exe" : "livekit/livekit-server"];
      if (target === "darwin-arm64") files.push("node/node");
      for (const binary of files) {
        const rel = `${CALL_VENDOR}/${binary}`;
        assert.equal(shouldStripPath(rel, bundle.platform, bundle.arch), false);
        assert.equal(await readFile(path.join(outDir, rel), "utf8"), `${target}:${binary}`);
        if (process.platform !== "win32" && target !== "win32-x64") assert.ok((await stat(path.join(outDir, rel))).mode & 0o111);
      }
      assert.equal(bundle.arch, target.split("-")[1]);
      assert.ok(bundle.builtAt);
      assert.ok(res.stats.filesCopied > 10);
      assert.ok(res.stats.filesStripped > 0);

      // Verify built prompts exist
      for (const role of ["lead", "teammate", "agent"]) {
        const prompt = await readFile(path.join(outDir, `harness/prompts/.build/${role}.pi.md`), "utf8");
        assert.ok(prompt.length > 100);
      }
      for (const file of ["skills/harness-engineering/SKILL.md", "companion/skill-defaults/prompting-principles/SKILL.md",
        "companion/providers.mjs", "companion/settlement.mjs", "pi-runtime/features/session-link/agent-allocation.mjs"]) {
        assert.ok(await readFile(path.join(outDir, "harness", file), "utf8"), file);
      }
      const paths = resolveRuntimePaths({ env: { HOME: scratch, RUBATO_BUNDLE_DIR: outDir } });
      for (const [root, part] of [[paths.promptsDir, "companion/memory.pi.md"],
        [paths.promptsDir, "companion/companion.pi.md"],
        [paths.promptsDir, "companion/wake-first-meeting.pi.md"],
        [paths.companionDir, "product-skills/companion-first-week/SKILL.md"]]) {
        const file = path.join(root, part);
        assert.equal(await readFile(file, "utf8"), await readFile(path.join(REPO_ROOT, path.relative(outDir, file)), "utf8"));
      }
      await assert.rejects(readFile(path.join(outDir, "harness/companion/skills/prompting-principles/SKILL.md")), { code: "ENOENT" });

      // Verify target-specific native binary kept under engine/pi and wrong-platform stripped
      const keptPrebuild = path.join(outDir, `engine/pi/node_modules/native-pkg/prebuilds/${nativeTarget}/native.node`);
      assert.ok(await readFile(keptPrebuild, "utf8"));
      assert.ok(await readFile(path.join(outDir, "engine/pi/rubato-install.json"), "utf8"));
      assert.ok(await readFile(path.join(outDir, "engine/plugin/package.json"), "utf8"));
      const otherTarget = target === "darwin-arm64" ? "win32-x64" : "darwin-arm64";
      await assert.rejects(
        readFile(path.join(outDir, `engine/pi/node_modules/native-pkg/prebuilds/${otherTarget}/native.node`)),
      );
      await assert.rejects(readFile(path.join(outDir, "engine/pi/index.mjs.map")));
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test("stage-rubato-bundle: dedupeSubNodeModules keeps the whole dependency chain over a sub-only version (call-agent protobuf v1)", async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), "rubato-dedupe-chain-test-"));
  try {
    const writePkg = async (rel, name, version, dependencies = undefined) => {
      const dir = path.join(scratch, rel);
      await mkdir(dir, { recursive: true });
      await writeFile(
        path.join(dir, "package.json"),
        JSON.stringify({ name, version, ...(dependencies ? { dependencies } : {}) }),
      );
      await writeFile(path.join(dir, "index.js"), "export default 1;\n");
    };
    const sub = "harness/companion/call-agent/node_modules";
    await writePkg("node_modules/@bufbuild/protobuf", "@bufbuild/protobuf", "2.14.0");
    await writePkg("node_modules/@livekit/protocol", "@livekit/protocol", "1.55.0", { "@bufbuild/protobuf": "^1.10.0" });
    await writePkg("node_modules/livekit-server-sdk", "livekit-server-sdk", "2.19.3", { "@livekit/protocol": "^1.55.0" });
    await writePkg("node_modules/jose", "jose", "5.0.0");

    await writePkg(`${sub}/@bufbuild/protobuf`, "@bufbuild/protobuf", "1.10.1");
    await writePkg(`${sub}/@livekit/protocol`, "@livekit/protocol", "1.55.0", { "@bufbuild/protobuf": "^1.10.0" });
    await writePkg(`${sub}/livekit-server-sdk`, "livekit-server-sdk", "2.19.3", { "@livekit/protocol": "^1.55.0", jose: "^5.0.0" });
    await writePkg(`${sub}/jose`, "jose", "5.0.0");

    const res = await dedupeSubNodeModules(scratch);
    assert.equal(res.packages, 1);
    assert.equal(existsSync(path.join(scratch, sub, "jose")), false);
    assert.equal(existsSync(path.join(scratch, sub, "@bufbuild/protobuf")), true);
    assert.equal(existsSync(path.join(scratch, sub, "@livekit/protocol")), true);
    assert.equal(existsSync(path.join(scratch, sub, "livekit-server-sdk")), true);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test("electron-builder.rubato: configures Rubato identity, extraResources, GitHub publish, and signing", () => {
  const macUnsigned = createRubatoBuilderConfig({
    target: "darwin-arm64",
    stagedRubatoDir: "/tmp/staged/rubato",
    outputDir: "/tmp/out",
    repoRoot: REPO_ROOT,
    env: {},
  });
  assert.equal(macUnsigned.appId, RUBATO_APP_ID);
  assert.equal(macUnsigned.productName, RUBATO_PRODUCT_NAME);
  assert.deepEqual(macUnsigned.publish, [RUBATO_PUBLISH_CONFIG]);
  assert.equal(macUnsigned.mac.identity, null);
  assert.equal(macUnsigned.mac.notarize, false);
  assert.equal(macUnsigned.mac.hardenedRuntime, false);
  assert.deepEqual(
    macUnsigned.mac.target.map((t) => t.target),
    ["dmg", "zip"],
  );
  assert.ok(macUnsigned.extraResources.some((r) => r.to === "rubato"));
  assert.equal(/T3\s*Code/i.test(JSON.stringify(macUnsigned)), false);

  const macSigned = createRubatoBuilderConfig({
    target: "darwin-arm64",
    stagedRubatoDir: "/tmp/staged/rubato",
    repoRoot: REPO_ROOT,
    env: {
      CSC_LINK: "base64-cert",
      CSC_KEY_PASSWORD: "secret",
      APPLE_API_KEY: "key",
      APPLE_API_KEY_ID: "8KG4DJQ95B",
      APPLE_API_ISSUER: "issuer-uuid",
    },
  });
  assert.equal(macSigned.mac.hardenedRuntime, true);
  assert.equal(macSigned.mac.notarize, true);
  assert.equal("identity" in macSigned.mac, false);

  const winUnsigned = createRubatoBuilderConfig({
    target: "win32-x64",
    stagedRubatoDir: "/tmp/staged/rubato",
    repoRoot: REPO_ROOT,
    env: {},
  });
  assert.equal(winUnsigned.appId, RUBATO_APP_ID);
  assert.equal(winUnsigned.win.target[0].target, "nsis");
  assert.equal(winUnsigned.win.target[0].arch[0], "x64");
  assert.equal("azureSignOptions" in winUnsigned.win, false);
  assert.equal(/T3\s*Code/i.test(JSON.stringify(winUnsigned)), false);

  const winAzure = resolveSigningOptions("win32", {
    AZURE_TRUSTED_SIGNING_ENDPOINT: "https://eus.codesigning.azure.net/",
    AZURE_TRUSTED_SIGNING_ACCOUNT_NAME: "rubato-acct",
    AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME: "rubato-profile",
    AZURE_TRUSTED_SIGNING_PUBLISHER_NAME: "CN=Rubato",
  });
  assert.equal(winAzure.signed, true);
  assert.equal(winAzure.mode, "azure");
  assert.equal(winAzure.azureSignOptions.publisherName, "CN=Rubato");
});

test("verify-desktop-package: validates macOS .app and Windows win-unpacked and catches defects", async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), "rubato-verify-test-"));
  try {
    const fakeEngine = path.join(scratch, "fake-engine");
    await makeFakeEngine(fakeEngine);

    // Workspace dependency links become real files in the shipped bundle.
    if (process.platform !== "win32") {
      await symlink("index.mjs", path.join(fakeEngine, "linked-entry.mjs"));
      await symlink("missing-file", path.join(fakeEngine, "broken-entry.mjs"));
    }

    // 1. Valid macOS .app
    const macApp = path.join(scratch, "dist-mac/mac-arm64/Rubato.app");
    const macRes = path.join(macApp, "Contents/Resources");
    await mkdir(macRes, { recursive: true });
    await writeFile(
      path.join(macApp, "Contents/Info.plist"),
      `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>app.rubato.t3</string>
  <key>CFBundleName</key><string>Rubato</string>
  <key>CFBundleShortVersionString</key><string>0.2.0</string>
</dict></plist>`,
    );
    await writeFile(path.join(macRes, "app-update.yml"), "provider: github\nowner: keepitmello\nrepo: Rubato\n");
    await writeFile(path.join(macRes, "app.asar"), FAKE_BACKEND_ASAR);
    await stageRubatoBundle({
      outputDir: path.join(macRes, "rubato"),
      target: "darwin-arm64",
      callRuntimeDir: await fakeCallRuntime(scratch, "darwin-arm64"),
      version: "0.2.0",
      repoRoot: REPO_ROOT,
      engineDir: fakeEngine,
    });
    if (process.platform !== "win32") {
      const pi = path.join(macRes, "rubato", "engine", "pi");
      assert.ok((await lstat(path.join(pi, "linked-entry.mjs"))).isFile());
      assert.equal(await readFile(path.join(pi, "linked-entry.mjs"), "utf8"), "export const ok = true;\n");
      await assert.rejects(lstat(path.join(pi, "broken-entry.mjs")), { code: "ENOENT" });
    }
    const macArtifacts = path.join(scratch, "dist-mac");
    await writeFile(path.join(macArtifacts, "Rubato-0.2.0-arm64.dmg"), "dmg");
    await writeFile(path.join(macArtifacts, "Rubato-0.2.0-arm64.zip"), "zip");
    await writeFile(path.join(macArtifacts, "latest-mac.yml"), "version: 0.2.0\n");

    const macPass = await verifyDesktopPackage({
      appPath: macApp,
      target: "darwin-arm64",
      expectedVersion: "0.2.0",
      artifactsDir: macArtifacts,
    });
    assert.equal(macPass.ok, true, `Expected macOS verify pass, got: ${macPass.errors.join("; ")}`);

    const vendor = path.join(macRes, "rubato", CALL_VENDOR);
    await rm(path.join(vendor, "livekit/livekit-server"));
    await writeFile(path.join(vendor, "node/node"), "");
    const badRuntime = await verifyDesktopPackage({ appPath: macApp, target: "darwin-arm64" });
    assert.equal(badRuntime.ok, false);
    for (const binary of ["livekit/livekit-server", "node/node"]) {
      assert.ok(badRuntime.errors.includes(`Missing or empty call runtime: ${CALL_VENDOR}/${binary}`));
    }

    // 2. Branding leak + wrong-platform binary caught
    await writeFile(
      path.join(macApp, "Contents/Info.plist"),
      `<plist><dict><key>CFBundleIdentifier</key><string>com.t3tools.t3code</string><key>CFBundleName</key><string>T3 Code</string></dict></plist>`,
    );
    await writeFile(path.join(macRes, "rubato/engine/pi/leak.dll"), "bad");
    const macFail = await verifyDesktopPackage({ appPath: macApp, target: "darwin-arm64" });
    assert.equal(macFail.ok, false);
    assert.ok(macFail.errors.some((e) => e.includes("CFBundleIdentifier")));
    assert.ok(macFail.errors.some((e) => e.includes("Branding leak")));
    assert.ok(macFail.errors.some((e) => e.includes("forbidden/wrong-platform")));

    // 3. Valid Windows win-unpacked (single-archive runtime bundle)
    const winApp = path.join(scratch, "dist-win/win-unpacked");
    const winRes = path.join(winApp, "resources");
    await mkdir(winRes, { recursive: true });
    await writeFile(path.join(winApp, "Rubato.exe"), "exe");
    await writeFile(path.join(winRes, "app-update.yml"), "provider: github\nowner: keepitmello\nrepo: Rubato\n");
    await writeFile(path.join(winRes, "server.asar"), FAKE_BACKEND_ASAR);
    const winStaged = path.join(scratch, "staged-win-rubato");
    const stagedWin = await stageRubatoBundle({
      outputDir: winStaged,
      target: "win32-x64",
      callRuntimeDir: await fakeCallRuntime(scratch, "win32-x64"),
      version: "0.2.0",
      repoRoot: REPO_ROOT,
      engineDir: fakeEngine,
    });
    await packBundleArchive(winStaged, {
      archivePath: path.join(winRes, BUNDLE_ARCHIVE_FILENAME),
      manifestPath: path.join(winRes, BUNDLE_ARCHIVE_MANIFEST),
      manifestMeta: stagedWin.bundle,
    });
    const winArtifacts = path.join(scratch, "dist-win");
    await writeFile(path.join(winArtifacts, "Rubato-0.2.0-x64.exe"), "nsis");
    await writeFile(path.join(winArtifacts, "latest.yml"), "version: 0.2.0\n");

    const winPass = await verifyDesktopPackage({
      appPath: winApp,
      target: "win32-x64",
      expectedVersion: "0.2.0",
      artifactsDir: winArtifacts,
    });
    assert.equal(winPass.ok, true, `Expected Windows verify pass, got: ${winPass.errors.join("; ")}`);
    assert.ok(winPass.checks.includes(`Bundled call runtime: ${CALL_VENDOR}/livekit/livekit-server.exe`));
    assert.ok(winPass.checks.some((c) => c.includes("Windows bundle archive verified & extracted")));
    assert.ok(winPass.checks.some((c) => c.includes("zero loose resources/rubato")));

    // 4. Windows verifier rejects leaked loose resources/rubato/ and tampered archive SHA-256
    await mkdir(path.join(winRes, "rubato"), { recursive: true });
    const winLooseFail = await verifyDesktopPackage({
      appPath: winApp,
      target: "win32-x64",
      expectedVersion: "0.2.0",
    });
    assert.equal(winLooseFail.ok, false);
    assert.ok(winLooseFail.errors.some((e) => e.includes("Unexpected loose rubato directory")));
    await rm(path.join(winRes, "rubato"), { recursive: true, force: true });

    const origArchive = await readFile(path.join(winRes, BUNDLE_ARCHIVE_FILENAME));
    const tampered = Buffer.from(origArchive);
    tampered[tampered.length - 1] ^= 0xff;
    await writeFile(path.join(winRes, BUNDLE_ARCHIVE_FILENAME), tampered);
    const winTamperFail = await verifyDesktopPackage({
      appPath: winApp,
      target: "win32-x64",
      expectedVersion: "0.2.0",
    });
    assert.equal(winTamperFail.ok, false);
    assert.ok(winTamperFail.errors.some((e) => e.includes("extraction/integrity failed")));

    // The current installer contains four independent archives; the verifier
    // must reconstruct the whole tree and reject a missing immutable pack.
    await rm(path.join(winRes, BUNDLE_ARCHIVE_FILENAME));
    await writeFile(path.join(winStaged, "engine/pi/rubato-pi-stage.json"), "{}");
    await packWindowsBundleV2(winStaged, { outputDir: winRes, manifestMeta: stagedWin.bundle });
    const verifyV2 = () => verifyDesktopPackage({ appPath: winApp, target: "win32-x64", expectedVersion: "0.2.0", artifactsDir: winArtifacts });
    const split = await verifyV2();
    assert.ok(split.ok, split.errors.join("; "));
    await rm(path.join(winRes, windowsPackFile("engine-deps")));
    assert.ok((await verifyV2()).errors.some(error => error.includes(windowsPackFile("engine-deps"))));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test("stage & verify: preserves rubato-pi-stage.json sealed files, stages scheduler, and preserves rubato/node_modules", async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), "rubato-sealed-test-"));
  try {
    const fakeEngine = path.join(scratch, "fake-engine");
    await makeFakeEngine(fakeEngine);
    await mkdir(path.join(fakeEngine, "node_modules/@earendil-works/pi-coding-agent/dist/core/extensions"), { recursive: true });
    await writeFile(path.join(fakeEngine, "node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/types.d.ts"), "export type X = 1;\n");
    await mkdir(path.join(fakeEngine, "rubato-features/terminal/native/prebuilds/win32-x64"), { recursive: true });
    await writeFile(path.join(fakeEngine, "rubato-features/terminal/native/prebuilds/win32-x64/senpi_pty.win32-x64.node"), "pty");
    await writeFile(
      path.join(fakeEngine, "rubato-pi-stage.json"),
      JSON.stringify({
        files: [{ path: "node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/types.d.ts" }],
        addedFiles: [{ path: "rubato-features/terminal/native/prebuilds/win32-x64/senpi_pty.win32-x64.node" }],
      }, null, 2),
    );

    const macApp = path.join(scratch, "Rubato.app");
    const macRes = path.join(macApp, "Contents/Resources");
    await mkdir(macRes, { recursive: true });
    await writeFile(
      path.join(macApp, "Contents/Info.plist"),
      `<plist><dict><key>CFBundleIdentifier</key><string>app.rubato.t3</string><key>CFBundleName</key><string>Rubato</string><key>CFBundleShortVersionString</key><string>0.2.0</string></dict></plist>`,
    );
    await writeFile(path.join(macRes, "app-update.yml"), "provider: github\nowner: keepitmello\nrepo: Rubato\n");
    await writeFile(path.join(macRes, "app.asar"), FAKE_BACKEND_ASAR);

    const rubatoDir = path.join(macRes, "rubato");
    await stageRubatoBundle({
      outputDir: rubatoDir,
      target: "darwin-arm64",
      callRuntimeDir: await fakeCallRuntime(scratch, "darwin-arm64"),
      version: "0.2.0",
      repoRoot: REPO_ROOT,
      engineDir: fakeEngine,
    });

    // Sealed .d.ts & win32 prebuild survived darwin-arm64 staging, scheduler staged, node_modules/jsonc-parser staged
    assert.ok(await readFile(path.join(rubatoDir, "engine/pi/node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/types.d.ts"), "utf8"));
    assert.ok(await readFile(path.join(rubatoDir, "engine/pi/rubato-features/terminal/native/prebuilds/win32-x64/senpi_pty.win32-x64.node"), "utf8"));
    assert.ok(await readFile(path.join(rubatoDir, "harness/scheduler/src/service.mjs"), "utf8"));
    assert.ok(await readFile(path.join(rubatoDir, "node_modules/jsonc-parser/package.json"), "utf8"));

    // Resolve the scan service and the live skill in the staged
    // desktop, with no source checkout dependencies or personal settings.
    const { createOnboardingService } = await import(pathToFileURL(path.join(rubatoDir, "harness/t3-integration/src/onboarding/service.mjs")).href);
    const env = { HOME: scratch, USERPROFILE: scratch };
    assert.deepEqual((await createOnboardingService({ env }).handle("scan")).items, []);
    assert.ok(await readFile(path.join(rubatoDir, "harness/skills/harness-engineering/SKILL.md"), "utf8"));

    // electron-builder config explicitly preserves rubato/node_modules via extraResources
    const ebConfig = createRubatoBuilderConfig({ target: "darwin-arm64", stagedRubatoDir: rubatoDir, repoRoot: REPO_ROOT });
    assert.ok(ebConfig.extraResources.some((entry) => entry.to === "rubato/node_modules"));

    // Verifier passes when intact, and catches missing sealed file or dropped node_modules/jsonc-parser
    const pass = await verifyDesktopPackage({ appPath: macApp, target: "darwin-arm64", expectedVersion: "0.2.0" });
    assert.equal(pass.ok, true, `Expected sealed verify pass, got: ${pass.errors.join("; ")}`);

    await rm(path.join(rubatoDir, "engine/pi/node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/types.d.ts"));
    await rm(path.join(rubatoDir, "node_modules/jsonc-parser"), { recursive: true, force: true });
    const fail = await verifyDesktopPackage({ appPath: macApp, target: "darwin-arm64", expectedVersion: "0.2.0" });
    assert.equal(fail.ok, false);
    assert.ok(fail.errors.some((e) => e.includes("rubato-pi-stage.json")));
    assert.ok(fail.errors.some((e) => e.includes("jsonc-parser")));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test("build-desktop-release: the server reports the release version the desktop app carries", async (t) => {
  const t3 = await mkdtemp(path.join(tmpdir(), "rubato-stamp-"));
  t.after(() => rm(t3, { recursive: true, force: true }));
  for (const [rel, pkg] of [
    ["apps/desktop", { name: "@t3tools/desktop", version: "0.1.13", main: "dist-electron/main.cjs" }],
    ["apps/server", { name: "t3", version: "0.1.13", bin: { t3: "dist/bin.mjs" } }],
  ]) {
    await mkdir(path.join(t3, rel), { recursive: true });
    await writeFile(path.join(t3, rel, "package.json"), JSON.stringify(pkg));
  }
  await stampReleasePackageJsons(t3, "0.1.28");
  const read = async (rel) => JSON.parse(await readFile(path.join(t3, rel, "package.json"), "utf8"));
  const desktop = await read("apps/desktop");
  const server = await read("apps/server");
  assert.equal(desktop.version, "0.1.28");
  assert.equal(desktop.productName, RUBATO_PRODUCT_NAME);
  assert.equal(server.version, "0.1.28");
  assert.equal(server.name, "t3");
  assert.deepEqual(server.bin, { t3: "dist/bin.mjs" });
  assert.equal(server.productName, undefined);
});

test("build-desktop-release: scrubs empty signing env vars and refuses live ~/.rubato/t3-source", async () => {
  const cleaned = sanitizeBuilderEnv(
    { CSC_LINK: "   ", WIN_CSC_LINK: "cert-win", WIN_CSC_KEY_PASSWORD: "pw", APPLE_API_KEY: "" },
    "win32",
  );
  assert.equal(cleaned.CSC_LINK, "cert-win");
  assert.equal(cleaned.CSC_KEY_PASSWORD, "pw");
  assert.equal("APPLE_API_KEY" in cleaned, false);

  await assert.rejects(
    buildDesktopRelease({ t3Dir: path.join(homedir(), ".rubato", "t3-source") }),
    /Refusing to package directly inside live/,
  );
});

test("desktop-release-edits: overlay exists and all edits apply cleanly at pinned T3 commit", async () => {
  for (const rel of desktopReleaseOverlays) {
    assert.ok(existsSync(path.join(INTEGRATION_DIR, "overlay", rel)), `${rel} is missing`);
  }
  const releaseUpdates = await readFile(
    path.join(INTEGRATION_DIR, "overlay", "apps/desktop/src/updates/RubatoReleaseUpdates.ts"),
    "utf8",
  );
  assert.ok(releaseUpdates.includes("canRestartNow"), "the release updater must integrate canRestartNow()");
  assert.ok(releaseUpdates.includes("stopBundledEngine"), "the release updater must integrate stopBundledEngine()");
  // A phone's restart and update go through the same guarded calls as Settings > About's.
  assert.ok(
    releaseUpdates.includes("restart: () => restartPackagedRubatoApp(electron.app, hooks)"),
    "a phone's restart must use restartPackagedRubatoApp",
  );
  assert.ok(
    releaseUpdates.includes("update: () => installFromPhone(updater)") &&
      releaseUpdates.includes('updater.updateNow("phone")'),
    "a phone's update must use the release updater",
  );

  const t3Source = process.env.T3_SOURCE || path.join(homedir(), ".rubato", "t3-source");
  const pinned = JSON.parse(await readFile(path.join(INTEGRATION_DIR, "upstream.json"), "utf8"));
  let hasT3Git = false;
  try {
    execFileSync("git", ["-C", t3Source, "cat-file", "-e", `${pinned.upstreamCommit}^{commit}`], { stdio: "ignore" });
    hasT3Git = true;
  } catch {
    hasT3Git = false;
  }
  if (!hasT3Git) return;

  for (const [relative, digest] of Object.entries(desktopReleaseTargetHashes)) {
    const original = execFileSync("git", ["-C", t3Source, "show", `${pinned.upstreamCommit}:${relative}`], {
      maxBuffer: 1 << 28,
    });
    assert.equal(createHash("sha256").update(original).digest("hex"), digest, `${relative} hash mismatch`);
  }

  for (const [relative, changes] of Object.entries(desktopReleaseEdits)) {
    let text = execFileSync("git", ["-C", t3Source, "show", `${pinned.upstreamCommit}:${relative}`], {
      encoding: "utf8",
      maxBuffer: 1 << 28,
    });
    for (const [anchor, addition, mode] of changes) {
      assert.equal(text.split(anchor).length, 2, `${relative}: anchor not unique -> ${anchor.slice(0, 60)}`);
      text = mode === "replace" ? text.replace(anchor, addition) : text.replace(anchor, addition + anchor);
    }
  }
});

test("desktop release prepares SHA-pinned call runtimes before each build", async () => {
  const workflow = await readFile(WORKFLOW_PATH, "utf8");
  for (const [job, target] of [["macos", "darwin-arm64"], ["windows", "win32-x64"], ["wsl", "wsl-x64"]]) {
    const steps = workflow.split(`  build-${job}:\n`)[1].split(/\n  [\w-]+:\n/)[0];
    const prepare = steps.indexOf(`node harness/t3-integration/packaging/call-runtime.mjs ${target}`);
    const builder = job === "wsl" ? "build-wsl-runtime.mjs" : "build-desktop-release.mjs";
    assert.ok(prepare >= 0 && prepare < steps.indexOf(builder));
    const source = await readFile(path.join(INTEGRATION_DIR, "packaging", builder), "utf8");
    assert.ok(source.includes("RUBATO_CALL_RUNTIME_DIR"));
    assert.match(source, /stageRubatoBundle\(\{[^}]*callRuntimeDir/);
    if (job === "wsl") assert.match(source, /const target = 'wsl-x64'/);
    for (const asset of callAssets[target]) {
      assert.match(asset.sha256, /^[a-f0-9]{64}$/);
      assert.throws(() => verifyCallAsset(asset, Buffer.from("tampered")), /SHA-256 mismatch/);
    }
  }
  assert.match(callAssets["darwin-arm64"][1].url, /^https:\/\/nodejs\.org\/dist\/v24\./);
  assert.match(callAssets["wsl-x64"][0].url, /_linux_amd64\.tar\.gz$/);
  assert.match(callAssets["win32-x64"][0].url, /_windows_amd64\.zip$/);
});

test("desktop-release.yml & release-cache-warm.yml workflow contracts", async () => {
  const yml = await readFile(WORKFLOW_PATH, "utf8");
  const warmYml = await readFile(
    path.join(REPO_ROOT, ".github/workflows/release-cache-warm.yml"),
    "utf8",
  );

  // Triggers & manual overrides
  assert.match(yml, /tags:\s*\n\s*-\s*'v\*\.\*\.\*'/);
  assert.match(yml, /workflow_dispatch:/);
  assert.match(yml, /\bversion:/);
  assert.match(yml, /\bdry_run:/);
  assert.match(yml, /\bforce_all_platforms:/);

  // Parallel jobs & runners
  assert.match(yml, /\bbuild-macos:\n[\s\S]*?runs-on:\s*macos-26\s*\n/);
  assert.match(yml, /\bbuild-windows:\n[\s\S]*?runs-on:\s*windows-latest/);
  assert.match(yml, /\bbuild-android:\n[\s\S]*?runs-on:\s*ubuntu-latest/);
  // Both desktop jobs must install root Bun workspace links before stage-rubato-bundle bundles dream/user-memory CLIs.
  assert.equal((yml.match(/bun install --frozen-lockfile --ignore-scripts/g) ?? []).length >= 2, true);
  assert.ok(yml.includes("Carry forward verified Rubato.apk + Rubato.json when mobile is unchanged"));
  assert.match(
    yml,
    /\bpublish-release:\n[\s\S]*?needs:\s*\[preflight,\s*build-macos,\s*build-windows,\s*build-android\]/,
  );
  assert.match(yml, /if:\s*(?:>-\s*)?\$\{\{\s*!inputs\.dry_run\b/);

  // Cache architecture: restore-only on tag runs, no raw actions/cache@v4 write contention
  assert.equal(yml.includes("uses: actions/cache@v4"), false, "desktop-release.yml must use actions/cache/restore@v4 (+ conditional save on rubato/base) to prevent dead tag cache writes and macOS/iOS collisions");
  assert.ok(yml.includes("uses: actions/cache/restore@v4"));
  assert.ok(yml.includes("~/Library/Caches/ReactNative"));
  assert.ok(yml.includes("~/Library/Caches/RubatoXcodeCAS"));
  assert.ok(yml.includes("RUBATO_XCODE_CACHE: '1'"));

  // Default-branch cache warmer workflow contract
  assert.match(warmYml, /branches:\s*\[rubato\/base\]/);
  assert.ok(warmYml.includes("pnpm store prune"));
  assert.ok(warmYml.includes("~/Library/Caches/ReactNative"));

  // Lockfile-less runtime installs must refresh packuments against restored npm caches (avoid ETARGET on version bumps)
  for (const [label, text] of [["desktop-release.yml", yml], ["release-cache-warm.yml", warmYml]]) {
    for (const [pkg, method] of [["harness/pi-server", "ci"], ["harness/companion/call-agent", "install"]]) {
      const re = new RegExp(`npm ${method} --prefix ${pkg.replace(/\//g, "\\/")}[^\\n]+`, "g");
      const matches = text.match(re) ?? [];
      assert.equal(matches.length, text === yml ? 3 : 2, `${label} should install ${pkg} for each runtime`);
      for (const cmd of matches) {
        assert.ok(cmd.includes("--prefer-online"), `${label} ${pkg} install must use --prefer-online: ${cmd}`);
      }
    }
  }

  // macOS signing/notarize secrets + verify + v0.1.7 catalogue gate
  for (const secret of ["CSC_LINK", "CSC_KEY_PASSWORD", "APPLE_API_KEY", "APPLE_API_KEY_ID", "APPLE_API_ISSUER"]) {
    assert.ok(yml.includes(`secrets.${secret}`), `Missing macOS secret ${secret}`);
  }
  assert.ok(yml.includes("latest-mac.yml"));
  assert.ok(yml.includes("verify-desktop-package.mjs"));
  assert.ok(yml.includes("engine boots from the shipped bundle"));

  // Windows signing secrets + latest.yml
  assert.ok(yml.includes("secrets.WIN_CSC_LINK"));
  assert.ok(yml.includes("secrets.AZURE_TRUSTED_SIGNING_ENDPOINT"));
  assert.ok(yml.includes("latest.yml"));

  // Android JDK 17 + SDK + signing secrets + arm64-v8a + Gradle profile/cache/ccache + build-android.sh --apk
  assert.ok(yml.includes("java-version: '17'"));
  assert.ok(yml.includes("secrets.ANDROID_KEYSTORE_BASE64"));
  assert.ok(yml.includes("secrets.ANDROID_KEYSTORE_PROPERTIES_BASE64"));
  assert.ok(yml.includes("RUBATO_ANDROID_ABIS: arm64-v8a"));
  assert.ok(yml.includes("RUBATO_GRADLE_BUILD_CACHE: '1'"));
  assert.ok(yml.includes("RUBATO_GRADLE_PROFILE: '1'"));
  assert.ok(yml.includes("RUBATO_ANDROID_CCACHE: '1'"));
  assert.ok(yml.includes("gradle-profile-android"));
  assert.ok(yml.includes("build-android.sh --apk"));
  assert.ok(yml.includes("Rubato.apk"));
  assert.ok(yml.includes("Rubato.json"));

  // Per-platform immediate publish + npm/Electron caches + skip_windows option
  assert.match(yml, /\bskip_windows:/);
  assert.equal(yml.includes("to GitHub Release immediately"), false, "build jobs must not publish to the release themselves");
  assert.equal((yml.match(/gh release create/g) ?? []).length, 1, "only publish-release creates a release");
  assert.equal((yml.match(/gh release upload/g) ?? []).length, 1, "only publish-release uploads assets");
  assert.ok(yml.includes("~/Library/Caches/electron-builder"));
  assert.ok(yml.includes("~/AppData/Local/electron-builder/Cache"));
});

test("Windows server keeps WSL natives without widening the desktop or shipping other CPUs", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "rubato-wsl-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const windows = "node-pty/prebuilds/win32-x64/pty.node";
  const linux = [
    "node-pty/prebuilds/linux-x64/pty.node",
    "@yuuang/ffi-rs-linux-x64-gnu/ffi-rs.linux-x64-gnu.node",
    "@ff-labs/fff-bin-linux-x64-gnu/libfff_c.so",
    "@koromix/koffi-linux-x64/linux_x64/koffi.node",
  ];
  const excluded = [
    "node-pty/prebuilds/linux-arm64/pty.node",
    "node-pty/prebuilds/darwin-x64/pty.node",
    "lib/native.dylib",
    "lib/test.js.map",
  ];
  for (const includeWsl of [false, true]) {
    const nm = path.join(root, includeWsl ? "server" : "desktop", "node_modules");
    for (const file of [windows, ...linux, ...excluded]) {
      await mkdir(path.dirname(path.join(nm, file)), { recursive: true });
      await writeFile(path.join(nm, file), "fixture");
    }
    await pruneStagedNodeModules(nm, { targetPlatform: "win32", targetArch: "x64", includeWsl });
    assert.ok(existsSync(path.join(nm, windows)));
    for (const file of linux) assert.equal(existsSync(path.join(nm, file)), includeWsl, file);
    for (const file of excluded) assert.ok(!existsSync(path.join(nm, file)), file);
  }
});

test("bundle trimming: selectT3RuntimeExternalDeps drops bundled SDKs and pruneStagedNodeModules strips .ts & wrong-platform files", async () => {
  const { selectT3RuntimeExternalDeps } = await import("../packaging/build-desktop-release.mjs");

  assert.equal(shouldStripPath("node_modules/openai/src/index.ts", "darwin", "arm64"), true);
  assert.equal(shouldStripPath("packages/rubato-runtime/src/dream/child-env.ts", "darwin", "arm64"), false);
  assert.equal(
    shouldStripPath("node_modules/@anthropic-ai/claude-agent-sdk/vendor/ripgrep/x64-linux/rg", "darwin", "arm64"),
    true,
  );
  assert.equal(
    shouldStripPath("node_modules/@anthropic-ai/claude-agent-sdk/vendor/ripgrep/arm64-darwin/rg", "darwin", "arm64"),
    false,
  );

  const scratch = await mkdtemp(path.join(tmpdir(), "rubato-ext-deps-test-"));
  try {
    await mkdir(path.join(scratch, "scripts/lib"), { recursive: true });
    await writeFile(
      path.join(scratch, "scripts/lib/cli-external-packages.ts"),
      `const CLI_RUNTIME_EXTERNAL_PREFIXES = ["node-pty", "playwright-core", "@ff-labs/", "@napi-rs/keyring"];\nconst CURSOR_RUNTIME_DEPENDENCIES = ["zod"];\n`,
    );
    await writeFile(
      path.join(scratch, "scripts/lib/desktop-external-packages.ts"),
      `const DESKTOP_RUNTIME_EXTERNAL_PREFIXES = ["@napi-rs/keyring", "playwright-core"];\n`,
    );

    const { selectedServer, selectedDesktop } = await selectT3RuntimeExternalDeps(scratch, {
      serverDeps: {
        "@anthropic-ai/claude-agent-sdk": "^0.3.321",
        effect: "catalog:",
        "node-pty": "^1.2.0",
        "@ff-labs/fff-node": "0.11.0",
        zod: "^4.6.5",
      },
      desktopDeps: {
        "@clerk/electron": "catalog:",
        "dbus-next": "0.10.2",
        "electron-updater": "6.8.9",
        "@napi-rs/keyring": "^1.3.0",
        "playwright-core": "1.64.1",
      },
      platform: "darwin",
      arch: "arm64",
    });

    assert.equal("@anthropic-ai/claude-agent-sdk" in selectedServer, false);
    assert.equal("effect" in selectedServer, false);
    assert.equal(selectedServer["node-pty"], "^1.2.0");
    assert.equal(selectedServer["@ff-labs/fff-bin-darwin-arm64"], "0.11.0");
    assert.equal(selectedServer.zod, "^4.6.5");
    assert.equal("@clerk/electron" in selectedDesktop, false);
    assert.equal("dbus-next" in selectedDesktop, false);
    assert.equal(selectedDesktop["@napi-rs/keyring"], "^1.3.0");
    assert.equal(selectedDesktop["playwright-core"], "1.64.1");

    const nm = path.join(scratch, "node_modules");
    await mkdir(path.join(nm, "foo/src"), { recursive: true });
    await mkdir(path.join(nm, "foo/dist"), { recursive: true });
    await mkdir(path.join(nm, "foo/prebuilds/linux-x64"), { recursive: true });
    await writeFile(path.join(nm, "foo/src/index.ts"), "export const x = 1;\n");
    await writeFile(path.join(nm, "foo/dist/index.js"), "export const x = 1;\n");
    await writeFile(path.join(nm, "foo/LICENSE"), "MIT\n");
    await writeFile(path.join(nm, "foo/prebuilds/linux-x64/addon.node"), "elf");

    const pruned = await pruneStagedNodeModules(nm, { targetPlatform: "darwin", targetArch: "arm64" });
    assert.ok(pruned.filesRemoved >= 2);
    assert.ok(await readFile(path.join(nm, "foo/dist/index.js"), "utf8"));
    assert.ok(await readFile(path.join(nm, "foo/LICENSE"), "utf8"));
    await assert.rejects(readFile(path.join(nm, "foo/src/index.ts"), "utf8"));
    await assert.rejects(readFile(path.join(nm, "foo/prebuilds/linux-x64/addon.node"), "utf8"));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test("resolve-release-plan: classifies mobile changes, computes none/js-only/native plans, carries forward verified APK, and honors overrides", async () => {
  const { classifyMobileChangedPath, resolveReleasePlan, verifyAndroidReleasePair } = await import(
    "../packaging/resolve-release-plan.mjs"
  );
  const { createHash } = await import("node:crypto");

  assert.equal(classifyMobileChangedPath("t3:apps/mobile/src/features/companions/CallScreen.tsx"), "js");
  assert.equal(classifyMobileChangedPath("t3:packages/contracts/src/index.ts"), "js");
  assert.equal(classifyMobileChangedPath("t3:apps/mobile/src/features/companions/CallScreen.test.tsx"), "none");
  assert.equal(classifyMobileChangedPath("t3:apps/mobile/app.config.ts"), "native");
  assert.equal(classifyMobileChangedPath("t3:apps/mobile/modules/rubato-call/ios/RubatoCallModule.swift"), "native");
  assert.equal(classifyMobileChangedPath("t3:pnpm-lock.yaml"), "native");
  assert.equal(classifyMobileChangedPath("harness/t3-integration/mobile/deps-lock.json"), "native");
  assert.equal(classifyMobileChangedPath("harness/t3-integration/mobile/store/testflight.md"), "none");
  assert.equal(classifyMobileChangedPath("harness/companion/companion.mjs"), "none");

  const scratch = await mkdtemp(path.join(tmpdir(), "rubato-apk-pair-test-"));
  try {
    const apkBytes = Buffer.from("signed-rubato-apk-payload");
    const sha256 = createHash("sha256").update(apkBytes).digest("hex");
    await writeFile(path.join(scratch, "Rubato.apk"), apkBytes);
    await writeFile(
      path.join(scratch, "Rubato.json"),
      JSON.stringify({ versionCode: 29999999, runtime: "rt-1", size: apkBytes.length, sha256 }),
    );
    const ok = await verifyAndroidReleasePair(scratch);
    assert.equal(ok.ok, true);
    assert.equal(ok.sha256, sha256);

    await writeFile(path.join(scratch, "Rubato.apk"), Buffer.from("tampered"));
    await assert.rejects(verifyAndroidReleasePair(scratch), /byte size|SHA-256/);

    const pin = JSON.parse(await readFile(path.join(REPO_ROOT, "harness/t3-integration/upstream.json"), "utf8")).upstreamCommit;
    const prevT3 = path.join(scratch, "t3-prev");
    const headT3 = path.join(scratch, "t3-head");
    await mkdir(path.join(prevT3, "apps/mobile/src"), { recursive: true });
    await mkdir(path.join(headT3, "apps/mobile/src"), { recursive: true });
    await writeFile(path.join(prevT3, "apps/mobile/src/App.tsx"), "export const v = 1;\n");
    await writeFile(path.join(headT3, "apps/mobile/src/App.tsx"), "export const v = 1;\n");
    await writeFile(path.join(prevT3, "pnpm-lock.yaml"), "lockfileVersion: 9\n");
    await writeFile(path.join(headT3, "pnpm-lock.yaml"), "lockfileVersion: 9\n");

    const planNone = await resolveReleasePlan({
      repoRoot: REPO_ROOT,
      prevTag: "v0.1.6",
      prevT3PinOverride: pin,
      prevT3AppliedDir: prevT3,
      t3AppliedHeadDir: headT3,
      repoChangedFilesOverride: ["harness/companion/companion.mjs", "package.json"],
      hasExpoToken: true,
      prevHasAndroidApk: true,
    });
    const afterFailedTag = await resolveReleasePlan({
      repoRoot: REPO_ROOT, currentTag: "v0.1.7", prevTag: "v0.1.6", prevT3PinOverride: pin,
      prevT3AppliedDir: prevT3, t3AppliedHeadDir: headT3, repoChangedFilesOverride: ["package.json"],
      prevHasAndroidApk: false, hasExpoToken: true,
    });
    assert.equal(afterFailedTag.runIos, true);
    assert.equal(afterFailedTag.runAndroid, true);
    assert.equal(afterFailedTag.runMobileOta, false);
    assert.equal(planNone.mobileChange, "none");
    assert.equal(planNone.runIos, false);
    assert.equal(planNone.runAndroid, false);
    assert.equal(planNone.carryAndroidFrom, "v0.1.6");

    await writeFile(path.join(headT3, "apps/mobile/src/App.tsx"), "export const v = 2;\n");
    const planJsOta = await resolveReleasePlan({
      repoRoot: REPO_ROOT,
      prevTag: "v0.1.6",
      prevT3PinOverride: pin,
      prevT3AppliedDir: prevT3,
      t3AppliedHeadDir: headT3,
      repoChangedFilesOverride: ["harness/t3-integration/mobile/companion-edits.mjs"],
      hasExpoToken: true,
      prevHasAndroidApk: true,
    });
    assert.equal(planJsOta.mobileChange, "js-only");
    assert.equal(planJsOta.runIos, false);
    assert.equal(planJsOta.runAndroid, false);
    assert.equal(planJsOta.runMobileOta, true);
    assert.equal(planJsOta.carryAndroidFrom, "v0.1.6");

    await writeFile(path.join(headT3, "apps/mobile/app.config.ts"), "export default {};\n");
    const planNative = await resolveReleasePlan({
      repoRoot: REPO_ROOT,
      prevTag: "v0.1.6",
      prevT3PinOverride: pin,
      prevT3AppliedDir: prevT3,
      t3AppliedHeadDir: headT3,
      repoChangedFilesOverride: ["harness/t3-integration/mobile/shell-edits.mjs"],
      hasExpoToken: true,
      prevHasAndroidApk: true,
    });
    assert.equal(planNative.mobileChange, "native");
    assert.equal(planNative.runIos, true);
    assert.equal(planNative.runAndroid, true);
    assert.equal(planNative.carryAndroidFrom, "");
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test("resolve-release-plan: a desktop tag always runs macOS and Windows; manual skips only apply without a tag", async () => {
  const { resolveReleasePlan } = await import("../packaging/resolve-release-plan.mjs");
  const base = { repoRoot: REPO_ROOT, prevTag: "v0.1.6", repoChangedFilesOverride: ["harness/companion/companion.mjs"] };
  const tagged = await resolveReleasePlan({ ...base, currentTag: "v0.1.7", skipMacos: true, skipWindows: true });
  assert.equal(tagged.runMacos, true);
  assert.equal(tagged.runWindows, true);
  const forced = await resolveReleasePlan({ ...base, currentTag: "v0.1.7", forceAllPlatforms: true, skipWindows: true });
  assert.equal(forced.runWindows, true);
  const manual = await resolveReleasePlan({ ...base, skipMacos: true });
  assert.equal(manual.runMacos, false);
  assert.equal(manual.runWindows, true);
  const manualWin = await resolveReleasePlan({ ...base, skipWindows: true });
  assert.equal(manualWin.runMacos, true);
  assert.equal(manualWin.runWindows, false);
});

test("findStrippedImportTargets flags shipped code that imports a stripped file", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "rb-strip-imports-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const write = async (rel, text) => { await mkdir(path.dirname(path.join(root, rel)), { recursive: true }); await writeFile(path.join(root, rel), text); };
  // Runtime code under a nested doc/ folder is kept and its import is fine.
  await write("node_modules/yaml/dist/compose/composer.js", "var d = require('../doc/directives.js');");
  await write("node_modules/yaml/dist/doc/directives.js", "module.exports = {};");
  // A package that loads from its root docs/ folder would lose it to the strip rules.
  await write("node_modules/odd/index.js", "import { x } from './docs/runtime.js';");
  await write("node_modules/odd/docs/runtime.js", "export const x = 1;");
  // Type references in JSDoc are not runtime loads.
  await write("node_modules/undici/lib/cache.js", "/** @type {import('../types/cache.d.ts')} */");
  assert.deepEqual(await findStrippedImportTargets(root, "darwin", "arm64"), ["node_modules/odd/index.js -> ./docs/runtime.js"]);
  // Once staged the target is gone, and the import is still reported.
  await rm(path.join(root, "node_modules/odd/docs"), { recursive: true });
  assert.deepEqual(await findStrippedImportTargets(root, "darwin", "arm64"), ["node_modules/odd/index.js -> ./docs/runtime.js"]);
});

test("normalizeAsarHeaderLinks rewrites Windows backslash links to POSIX slashes without corrupting payload", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "rb-asar-links-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const asarPath = path.join(root, "server.asar");
  const payload = Buffer.from("console.log('rubato');\n", "utf8");
  const headerBuf = makeMinimalAsar({
    apps: {
      files: {
        server: {
          files: {
            dist: {
              files: {
                "bin.mjs": { size: payload.length, offset: "0" },
              },
            },
          },
        },
      },
    },
    node_modules: {
      files: {
        "ffi-rs": { link: "node_modules\\.pnpm\\ffi-rs@1.0.0\\node_modules\\ffi-rs" },
      },
    },
  });
  await writeFile(asarPath, Buffer.concat([headerBuf, payload]));

  const result = await normalizeAsarHeaderLinks(asarPath);
  assert.equal(result.fixedLinks, 1);

  const second = await normalizeAsarHeaderLinks(asarPath, { alignPayload: true });
  assert.equal(second.fixedLinks, 0);

  const raw = await readFile(asarPath);
  const headerBufSize = raw.readUInt32LE(4);
  const stringLen = raw.readUInt32LE(12);
  const parsed = JSON.parse(raw.subarray(16, 16 + stringLen).toString("utf8"));
  assert.equal(parsed.files.node_modules.files["ffi-rs"].link, "node_modules/.pnpm/ffi-rs@1.0.0/node_modules/ffi-rs");
  assert.deepEqual(raw.subarray(8 + headerBufSize), payload);
  assert.equal((8 + headerBufSize) % (256 * 1024), 0);
});

test("Windows builder config ships server.asar.unpacked and unpacks .exe binaries", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "rb-win-cfg-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const staged = path.join(root, "staged");
  const serverAsar = path.join(root, "server.asar");
  const serverUnpacked = `${serverAsar}.unpacked`;
  await mkdir(staged, { recursive: true });
  await mkdir(serverUnpacked, { recursive: true });
  await writeFile(serverAsar, "asar");

  const config = createRubatoBuilderConfig({
    target: "win32-x64",
    stagedRubatoDir: staged,
    serverAsarPath: serverAsar,
    serverAsarUnpackedPath: serverUnpacked,
    outputDir: path.join(root, "out"),
    env: {},
  });
  assert.ok(config.extraResources.some((entry) => entry.to === "server.asar"));
  assert.ok(
    config.extraResources.some(
      (entry) => entry.to === "server.asar.unpacked" && path.resolve(entry.from) === path.resolve(serverUnpacked),
    ),
    "Windows build must ship server.asar.unpacked beside server.asar",
  );
  assert.ok(
    config.extraResources.some(
      (entry) =>
        entry.to === "server.asar.unpacked/node_modules" &&
        path.resolve(entry.from) === path.resolve(path.join(serverUnpacked, "node_modules")),
    ),
    "Windows build must explicitly copy server.asar.unpacked/node_modules past electron-builder's root node_modules filter",
  );
  assert.ok(config.asarUnpack.includes("**/*.exe"), "Windows app.asar unpacks .exe helpers");
});

test("verifyDesktopPackage rejects Windows server.asar with backslash links or missing server.asar.unpacked files", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "rb-win-verify-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const appDir = path.join(root, "win-unpacked");
  const resourcesDir = path.join(appDir, "resources");
  await mkdir(resourcesDir, { recursive: true });
  await writeFile(path.join(appDir, "Rubato.exe"), "MZ");

  const iconBytes = await readFile(path.join(INTEGRATION_DIR, "assets/web/apple-touch-icon.png"));
  const iconSha = createHash("sha256").update(iconBytes).digest("hex");
  const iconDest = path.join(resourcesDir, "rubato/harness/t3-integration/assets/web/apple-touch-icon.png");
  await mkdir(path.dirname(iconDest), { recursive: true });
  await writeFile(iconDest, iconBytes);

  const badAsar = makeMinimalAsar({
    apps: {
      files: {
        server: {
          files: {
            dist: {
              files: {
                "bin.mjs": { size: 0, offset: "0" },
                client: {
                  files: {
                    "index.html": { size: 0, offset: "0" },
                    "apple-touch-icon.png": { size: iconBytes.length, offset: "0", integrity: { hash: iconSha } },
                  },
                },
              },
            },
          },
        },
      },
    },
    node_modules: {
      files: {
        "ffi-rs": { link: "node_modules\\.pnpm\\ffi-rs\\node_modules\\ffi-rs" },
        "node-pty": {
          files: {
            "pty.node": { size: 4, unpacked: true },
          },
        },
      },
    },
  });
  await writeFile(path.join(resourcesDir, "server.asar"), badAsar);

  const res = await verifyDesktopPackage({
    appPath: appDir,
    target: "win32-x64",
    expectUpdater: false,
  });
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => /backslash symlink/i.test(e)), `expected backslash symlink error, got: ${res.errors.join("; ")}`);
  assert.ok(res.errors.some((e) => /server\.asar\.unpacked is missing/i.test(e)), `expected missing unpacked error, got: ${res.errors.join("; ")}`);
});

test("Windows builder ships all v2 packs and rubato-bundle.json while macOS stays unpacked", () => {
  const winCfg = createRubatoBuilderConfig({
    target: "win32-x64",
    rubatoArchiveDir: "/tmp/stage/rubato-archive",
    outputDir: "/tmp/out-win",
    repoRoot: REPO_ROOT,
    env: {},
  });
  for (const kind of Object.keys(WINDOWS_PACK_MOUNTS)) {
    const file = windowsPackFile(kind);
    assert.ok(winCfg.extraResources.some(r => r.to === file && path.resolve(r.from) === path.resolve("/tmp/stage/rubato-archive", file)));
  }
  assert.ok(!winCfg.extraResources.some(r => r.to === BUNDLE_ARCHIVE_FILENAME));
  assert.ok(
    winCfg.extraResources.some(
      (r) => r.to === BUNDLE_ARCHIVE_MANIFEST && path.resolve(r.from) === path.resolve("/tmp/stage/rubato-archive", BUNDLE_ARCHIVE_MANIFEST),
    ),
    "Windows build must ship rubato-bundle.json",
  );
  assert.equal(
    winCfg.extraResources.some((r) => r.to === "rubato" || r.to === "rubato/node_modules"),
    false,
    "Windows archive build must NOT ship loose resources/rubato/ files",
  );

  // macOS ignores rubatoArchiveDir and stays 100% unpacked Resources/rubato/
  const macCfg = createRubatoBuilderConfig({
    target: "darwin-arm64",
    stagedRubatoDir: "/tmp/stage/rubato",
    rubatoArchiveDir: "/tmp/stage/rubato-archive",
    outputDir: "/tmp/out-mac",
    repoRoot: REPO_ROOT,
    env: {},
  });
  assert.ok(macCfg.extraResources.some((r) => r.to === "rubato"));
  assert.ok(macCfg.extraResources.some((r) => r.to === "rubato/node_modules"));
  assert.equal(
    macCfg.extraResources.some((r) => r.to === BUNDLE_ARCHIVE_FILENAME || r.to === BUNDLE_ARCHIVE_MANIFEST),
    false,
    "macOS build must stay unpacked for codesign --deep and notarization",
  );
});


test("WSL runtime resources ship as a checked pair, never a bare or mismatched server", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "wsl-payload-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const name = "wsl-runtime.tar.gz";
  const archive = path.join(dir, name);
  await writeFile(archive, "runtime");
  await assert.rejects(wslRuntimeResources(dir), /ENOENT/);
  await writeFile(`${archive}.sha256`, createHash("sha256").update("runtime").digest("hex") + "\n");
  assert.deepEqual((await wslRuntimeResources(dir)).map(resource => resource.to), [name, `${name}.sha256`]);
  assert.deepEqual(
    (await wslRuntimeResources(dir, { includeArchive: false })).map(resource => resource.to),
    [`${name}.sha256`],
    "on-demand mode ships only the verified sha256 file while still validating the archive",
  );
  await writeFile(archive, "broken");
  await assert.rejects(wslRuntimeResources(dir), /SHA-256 mismatch/);
  await assert.rejects(wslRuntimeResources(dir, { includeArchive: false }), /SHA-256 mismatch/);
});

test("shouldStripPath removes wrong-platform onnxruntime-node binaries, coverage, .bin duplicates, and Windows .pdb symbols", () => {
  // Windows x64 keeps only win32/x64 onnxruntime-node and strips linux/arm64 + .pdb + coverage + .bin
  assert.equal(shouldStripPath("node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime.dll", "win32", "x64"), false);
  assert.equal(shouldStripPath("node_modules/onnxruntime-node/bin/napi-v6/win32/arm64/onnxruntime.dll", "win32", "x64"), true);
  assert.equal(shouldStripPath("node_modules/onnxruntime-node/bin/napi-v6/linux/x64/libonnxruntime.so", "win32", "x64"), true);
  assert.equal(shouldStripPath("node_modules/onnxruntime-node/bin/napi-v6/linux/arm64/libonnxruntime.so", "win32", "x64"), true);
  assert.equal(shouldStripPath("node_modules/node-pty/prebuilds/win32-x64/conpty.pdb", "win32", "x64"), true);
  assert.equal(shouldStripPath("node_modules/fluent-ffmpeg/coverage/lcov.info", "win32", "x64"), true);
  assert.equal(shouldStripPath("node_modules/.bin/esbuild", "win32", "x64"), true);

  // Linux x64 (WSL runtime) keeps linux/x64 onnxruntime-node and strips win32 + linux/arm64 + .dll/.exe
  assert.equal(shouldStripPath("node_modules/onnxruntime-node/bin/napi-v6/linux/x64/libonnxruntime.so", "linux", "x64"), false);
  assert.equal(shouldStripPath("node_modules/onnxruntime-node/bin/napi-v6/linux/arm64/libonnxruntime.so", "linux", "x64"), true);
  assert.equal(shouldStripPath("node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime.dll", "linux", "x64"), true);
  assert.equal(shouldStripPath("node_modules/some-pkg/native.dll", "linux", "x64"), true);
  assert.equal(shouldStripPath("node_modules/some-pkg/tool.exe", "linux", "x64"), true);
});

test("server archive prioritizes stable binaries and dependencies before changing JS", () => {
  const files = ["app.js", "node_modules/lib/index.js", "assets/font.zst", "assets/doc.wasm", "node_modules/lib/a.wasm"];
  const expected = ["assets/doc.wasm", "assets/font.zst", "node_modules/lib/a.wasm", "node_modules/lib/index.js"];
  assert.deepEqual(serverAsarOrder(files), expected);
  assert.deepEqual(serverAsarOrder(files.reverse().map((file) => file.replaceAll("/", "\\"))), expected.map((file) => file.replaceAll("/", "\\")));
});

test("desktop npm cache tracks dependency inputs, not overlay registration hashes", async () => {
  const warm = await readFile(path.join(REPO_ROOT, ".github/workflows/release-cache-warm.yml"), "utf8");
  const release = await readFile(WORKFLOW_PATH, "utf8");
  const keys = (workflow) => workflow.split("\n").map(line => line.trim())
    .filter(line => line.startsWith("key:") && line.includes("-npm-electron-"));
  const warmed = keys(warm);
  const consumed = keys(release);
  assert.equal(warmed.length, 4); // macOS + Windows, restore + save
  assert.equal(consumed.length, 4);
  for (const key of warmed) {
    assert.ok(key.includes("steps.meta.outputs.t3_pin"));
    assert.ok(!key.includes("upstream.json"));
    for (const dep of ["harness/pi-server/package*.json", "harness/pi-runtime/package*.json",
      "harness/companion/call-agent/package*.json", "harness/t3-integration/packaging/electron-builder.rubato.mjs"]) {
      assert.ok(key.includes(dep), dep);
    }
  }
  assert.deepEqual(consumed, warmed.map(key => key.replace("steps.meta.outputs.t3_pin", "needs.preflight.outputs.t3_pin")));
});

test("warm macOS dependencies without downloading an exact CocoaPods cache", async () => {
  const warm = await readFile(path.join(REPO_ROOT, ".github/workflows/release-cache-warm.yml"), "utf8");
  const blocks = warm.split(/^      - /m);
  const probe = blocks.find(step => step.includes("id: cache-pods\n"));
  assert.match(probe, /lookup-only: true/);
  assert.ok(!probe.includes("restore-keys:"), "only an exact key can skip warming Pods");
  const fallback = blocks.find(step => step.includes("restore-keys:") && step.includes("ios-cocoapods-rn-"));
  assert.match(fallback, /if:.*steps\.cache-pods\.outcome == 'success'.*steps\.cache-pods\.outputs\.cache-hit != 'true'/);
  assert.match(fallback, /path: \*pods-path/);
  assert.match(fallback, /key: \*pods-key/);
});

test("Windows dedupes only identical private JS leaves at the actual next Node lookup", async (t) => {
  const root = realpathSync(await mkdtemp(path.join(tmpdir(), "rb-private-deps-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const owner = "engine/pi/node_modules/@earendil-works/pi-coding-agent";
  const local = `${owner}/node_modules`;
  const put = async (nm, name, source = "module.exports = 42;") => {
    const dir = path.join(root, nm, name);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0",
      ...(name === "peer" ? { peerDependencies: { zod: "*" } } : {}) }));
    await writeFile(path.join(dir, "index.js"), source);
  };
  for (const name of ["leaf", "sealed", "shadow", "peer", "patched"]) {
    await put("node_modules", name);
    await put(local, name, name === "patched" ? "module.exports = 43;" : undefined);
  }
  await put("engine/pi/node_modules", "shadow", "module.exports = 0;");
  const protectedPaths = new Set([`${local}/sealed`, "engine/pi/node_modules/shadow"]);
  assert.equal((await dedupeSubNodeModules(root, null, protectedPaths, "darwin")).packages, 0);
  assert.equal((await dedupeSubNodeModules(root, null, protectedPaths, "win32")).packages, 1);
  const { createRequire } = await import("node:module");
  const lookup = createRequire(path.join(root, owner, "main.js"));
  assert.equal(lookup.resolve("leaf"), path.join(root, "node_modules/leaf/index.js"));
  for (const name of ["sealed", "shadow", "peer", "patched"]) assert.equal(lookup.resolve(name), path.join(root, local, name, "index.js"));
});
