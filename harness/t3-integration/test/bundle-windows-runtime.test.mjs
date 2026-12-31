import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { validateCandidateStage } from "../../pi-runtime/features/rubato-components/validate-stage.mjs";
import { packWindowsBundleV2 } from "../../rubato-pi/src/bundle-archive.mjs";
import { prestageRubatoBundleV2, verifyUnpackedStageIntegrity } from "../overlay/apps/desktop/src/rubato/RubatoBundleUnpack.ts";
import { bundleWindowsRuntime, resolveWsWrapper, sealWindowsRuntime } from "../packaging/bundle-windows-runtime.mjs";
import { readEngineReceiptProtectedPaths } from "../packaging/stage-rubato-bundle.mjs";

const stage = "engine/pi/rubato-pi-stage.json";
const component = "engine/pi/rubato-features/rubato-components";
const outputs = ["rubato-chunks/server.mjs", "node_modules/vendor/worker.mjs", "engine/pi/node_modules/pi/native.node",
  "harness/companion/call-agent/node_modules/sdk/voice.ogg", "harness/skills/research/SKILL.md", "harness/prompts/lead.md"];

function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "rb-seal-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const src = path.join(dir, "stage");
  function put(name, content) {
    const file = path.join(src, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
  }
  put("bundle.json", { version: "1.0.0", commit: "test", platform: "win32", arch: "x64" });
  put("engine/pi/rubato-install.json", { hashes: {} });
  put(`${component}/bootstrap.mjs`, "export const ready = true;");
  put(`${component}/rubato-build.json`, { assets: [{ path: "bootstrap.mjs" }] });
  const hooks = ["dist/main.js", "dist/main.d.ts", "dist/core/agent-session-services.js", "dist/core/agent-session-services.d.ts"];
  put(stage, { files: hooks.map(hook => ({ path: `node_modules/@earendil-works/pi-coding-agent/${hook}`,
    patches: [`runtime-factories/${hook}`] })), addedFiles: [], binShims: [] });
  for (const key of outputs) put(key, key);
  sealWindowsRuntime(src);
  return { dir, src, put };
}

for (const mounted of [false, true]) {
  test(`deployed seal checks every output in both validators (${mounted ? "junctions" : "ordinary directories"})`, async t => {
    const { src, dir } = fixture(t);
    const outputDir = path.join(dir, "packs");
    const { manifest } = await packWindowsBundleV2(src, { outputDir });
    const root = mounted ? await prestageRubatoBundleV2(outputDir, { env: { LOCALAPPDATA: dir } }) : src;
    const at = key => path.join(root, key);
    const receipt = JSON.parse(readFileSync(at(stage)));
    assert.equal(receipt.deployed.files.length + 1, manifest.fileCount);
    assert.equal(createHash("sha256").update(readFileSync(at(stage))).digest("hex"), manifest.stageSha256);
    const { files } = await readEngineReceiptProtectedPaths(at("engine/pi"));
    assert.ok(files.has(outputs[2]));
    assert.ok(!files.has(`engine/pi/${receipt.files[0].path}`), "source hooks are provenance, not deployed files");
    const verify = [() => verifyUnpackedStageIntegrity(root, manifest.stageSha256), () => validateCandidateStage(at("engine/pi"), receipt)];
    for (const check of verify) await check();
    for (const key of outputs) {
      writeFileSync(at(key), "tampered");
      for (const check of verify) await assert.rejects(check(), /hash mismatch/);
      writeFileSync(at(key), key);
    }
    if (!mounted) {
      const alias = path.join(dir, "redirected", "engine/pi");
      mkdirSync(path.dirname(alias), { recursive: true });
      symlinkSync(at("engine/pi"), alias, "junction");
      await assert.rejects(validateCandidateStage(alias, receipt), /escaped runtime/);
    }
    if (process.platform !== "win32") {
      const escaped = path.join(dir, "outside");
      writeFileSync(escaped, outputs[1]);
      rmSync(at(outputs[1]));
      symlinkSync(escaped, at(outputs[1]));
      for (const check of verify) await assert.rejects(check(), /escaped runtime/);
    }
  });
}

test("the Windows compiler rejects non-Windows stages before producing output", async t => {
  const { src, dir, put } = fixture(t);
  for (const platform of ["darwin", "linux"]) {
    put("bundle.json", { platform });
    await assert.rejects(bundleWindowsRuntime(src, path.join(dir, "out")), /Not a Windows stage/);
  }
});

test("Windows runtime bundler preserves dynamic rubato-auth entrypoints", () => {
  const source = readFileSync(new URL("../packaging/bundle-windows-runtime.mjs", import.meta.url), "utf8");
  assert.match(source, /core\/model-runtime\.js/);
  assert.match(source, /utils\/open-browser\.js/);
});

test("Windows runtime bundler keeps @cursor/sdk and its runtime deps loose and external", () => {
  const source = readFileSync(new URL("../packaging/bundle-windows-runtime.mjs", import.meta.url), "utf8");
  assert.match(source, /"@cursor\/sdk"/);
  assert.match(source, /@statsig\\\/\(\?:js-client\|client-core\)/);
  assert.match(source, /\|zod\)/);
});

test("Windows runtime bundler resolves ws/wrapper.mjs whether local or hoisted by dedupe", () => {
  const local = "harness/companion/call-agent/node_modules/ws/wrapper.mjs";
  const hoisted = "node_modules/ws/wrapper.mjs";
  assert.equal(resolveWsWrapper([local, hoisted]), local);
  assert.equal(resolveWsWrapper([local]), local);
  assert.equal(resolveWsWrapper([hoisted]), hoisted);
  assert.throws(() => resolveWsWrapper([]), /Missing ws\/wrapper\.mjs/);
});
