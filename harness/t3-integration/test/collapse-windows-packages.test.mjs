import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { collapsePureJsPackages } from "../packaging/collapse-windows-packages.mjs";
import { findStrippedImportTargets } from "../packaging/stage-rubato-bundle.mjs";

async function stage(t) {
  const root = await mkdtemp(path.join(tmpdir(), "rubato-collapse-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function put(root, rel, text) {
  const file = path.join(root, rel);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
}

async function snapshot(dir) {
  const result = {};
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    result[path.relative(dir, file)] = await readFile(file, "utf8");
  }
  return result;
}

async function typebox(root, extra = {}) {
  const dir = path.join(root, "node_modules/typebox");
  await put(dir, "package.json", JSON.stringify({ name: "typebox", type: "module", sideEffects: false,
    exports: { ".": "./build/index.mjs", "./compile": { import: "./build/compile/index.mjs" } }, ...extra }));
  await put(dir, "build/index.mjs", 'export { token } from "./0.mjs"; export { peer } from "peer";');
  await put(dir, "build/compile/index.mjs", 'export { token } from "../0.mjs";');
  for (let i = 0; i < 16; i++) {
    await put(dir, `build/${i}.mjs`, i === 15 ? 'export const token = {};' : `export { token } from "./${i + 1}.mjs";`);
  }
  await put(root, "node_modules/peer/index.js", "exports.peer = {};\n");
  return dir;
}

test("split ESM reexports preserve Node subpaths, metadata, shared identity and deterministic output", async t => {
  const snapshots = [];
  for (let run = 0; run < 2; run++) {
    const root = await stage(t);
    const dir = await typebox(root);
    const meta = await readFile(path.join(dir, "package.json"), "utf8");
    assert.deepEqual(await collapsePureJsPackages(root), ["node_modules/typebox"]);
    await put(root, "probe.mjs", 'export { token, peer } from "typebox"; export { token as second } from "typebox/compile";');
    const { token, peer, second } = await import(pathToFileURL(path.join(root, "probe.mjs")));
    assert.equal(token, second);
    assert.equal(peer, createRequire(path.join(root, "probe.mjs"))("peer").peer);
    assert.equal(await readFile(path.join(dir, "package.json"), "utf8"), meta);
    assert.equal(existsSync(path.join(dir, "build/0.mjs")), false);
    assert.deepEqual(await findStrippedImportTargets(root, "win32", "x64"), []);
    snapshots.push(await snapshot(dir));
  }
  assert.deepEqual(...snapshots);
});

test("receipt files, native/data, fs lookups, private imports, nested modules and bins veto collapse", async t => {
  const root = await stage(t);
  for (const [prefix, file, text] of [
    ["native", "binding.node"], ["wasm", "lib.wasm"], ["asset", "model.onnx"], ["css", "style.css"],
    ["fs", "build/asset.mjs", 'import fs from "node:fs";'], ["url", "build/url.mjs", "export default import.meta.url"],
    ["nested", "node_modules/peer/index.js"], ["sealed"], ["bin"],
  ]) {
    const dir = await typebox(path.join(root, prefix), prefix === "bin" ? { bin: "build/index.mjs" } : {});
    if (file) await put(dir, file, text ?? "");
  }
  const before = await snapshot(root);
  const protectedPaths = new Set(["sealed/node_modules/typebox/build/0.mjs"]);
  assert.deepEqual(await collapsePureJsPackages(root, { protectedPaths }), []);
  assert.deepEqual(await snapshot(root), before);
  await put(root, "worker.mjs", 'import "typebox/build/0.mjs";');
  assert.deepEqual(await collapsePureJsPackages(root), []);
});

test("call-agent keeps worker and SDK paths, collapses private CJS telemetry, drops only type-only RxJS", async t => {
  for (const referenced of [true, false]) {
    const root = await stage(t);
    const dir = path.join(root, "harness/companion/call-agent");
    const nm = path.join(dir, "node_modules");
    await put(dir, "agent.mjs", 'import { value } from "@opentelemetry/core"; export default value;');
    await put(dir, "service.mjs", 'export const worker = new URL("./agent.mjs", import.meta.url);');
    await put(nm, "typed-emitter/package.json", JSON.stringify({ name: "typed-emitter", version: "2.1.0", optionalDependencies: { rxjs: "*" } }));
    await put(nm, "rxjs/package.json", JSON.stringify({ name: "rxjs", version: "7.8.2" }));
    if (referenced) await put(dir, "other.mjs", 'export const load = () => import("rxjs");');
    const core = path.join(nm, "@opentelemetry/core");
    await put(core, "package.json", JSON.stringify({ name: "@opentelemetry/core", main: "build/src/index.js" }));
    await put(core, "build/src/index.js", 'exports.value = require("./0");');
    for (let i = 0; i < 16; i++) {
      await put(nm, `rxjs/${i}.js`, "");
      await put(core, `build/src/${i}.js`, i === 15 ? "module.exports = 42;" : `module.exports = require("./${i + 1}");`);
    }
    await collapsePureJsPackages(root);
    const { worker } = await import(pathToFileURL(path.join(dir, "service.mjs")));
    assert.equal((await import(worker)).default, 42);
    assert.equal(createRequire(worker)("@opentelemetry/core").value, 42);
    assert.equal(existsSync(path.join(core, "build/src/0.js")), false);
    assert.equal(existsSync(path.join(nm, "rxjs")), referenced);
  }
});
