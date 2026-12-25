import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir, totalmem } from "node:os";
import path from "node:path";
import test from "node:test";
import * as lifecycle from "../overlay/apps/desktop/src/rubato/RubatoEngineLifecycle.ts";
import * as packaging from "../packaging/build-desktop-release.mjs";

test("Windows ships Node and its license, and rejects a runtime with Electron's heap ceiling", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "rubato-win-node-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const exe = path.join(root, "node.exe");
  await writeFile(path.join(root, "LICENSE"), "Node license");
  const run = (file, args) => {
    assert.equal(file, exe);
    assert.ok(args.includes("--max-old-space-size=8192"));
    return { status: 0, stdout: "ok" };
  };
  const resources = await packaging.windowsNodeResources(exe, run);
  assert.deepEqual(resources.map((r) => r.to), ["engine/node.exe", "engine/LICENSE"]);
  await assert.rejects(packaging.windowsNodeResources(exe, () => ({ status: 1 })), /Node/);
  await assert.rejects(packaging.windowsNodeResources(path.join(root, "other/node.exe"), run), /ENOENT/);
});

test("the Windows shared engine gets headroom, without passing a heap override to its tools", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "rubato-win-launch-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const resourcesPath = path.join(root, "resources");
  const bin = path.join(resourcesPath, "engine", "node.exe");
  await mkdir(path.dirname(bin), { recursive: true });
  const cli = path.join(root, "cli.mjs");
  await writeFile(cli, `
    import { getHeapStatistics } from "node:v8";
    process.on("message", ({ type }) => { if (type === ${JSON.stringify(lifecycle.ENGINE_STOP_MESSAGE)}) process.exit(0); });
    process.send({ args: process.argv.slice(2), heap: getHeapStatistics().heap_size_limit / 2**20,
      options: process.env.NODE_OPTIONS, electron: process.env.ELECTRON_RUN_AS_NODE });
  `);
  const env = { ...process.env, RUBATO_BUNDLE_DIR: root, ELECTRON_RUN_AS_NODE: "1", NODE_OPTIONS: "--no-warnings" };
  const calls = [];
  const deps = {
    env, platform: "win32", resourcesPath, execPath: "Rubato.exe",
    loadResolver: async () => ({
      resolveRuntimePaths: () => ({ stateDir: root, agentDir: path.join(root, "agent"), piServerCli: cli }),
      packagedRuntimeEnv: () => ({}), syncBundledAssets: async () => {},
    }),
    log() {}, backoff: { maxFailures: 0 }, stopTimeoutMs: 5000,
    spawn(command, args, options) {
      calls.push([command, ...args]);
      return spawn(process.execPath, args, options);
    },
  };
  const launch = lifecycle.engineLaunch;
  assert.equal(launch(deps).command, deps.execPath, "legacy resources still boot");
  await writeFile(bin, "staged executable");
  assert.equal(launch({ ...deps, platform: "darwin" }).command, deps.execPath);
  assert.deepEqual(launch(deps).flags, ["--max-old-space-size-percentage=50"]);
  for (const option of ["--max_old_space_size=3072", "--max-old-space-size-percentage=25", "--max_old_space_size_percentage=25", "--max-heap-size=3072"]) {
    assert.deepEqual(launch({ ...deps, env: { NODE_OPTIONS: option } }).flags, []);
  }
  const report = Promise.withResolvers();
  const engine = lifecycle.createEngineLifecycle({ ...deps, spawn(...args) {
    const child = deps.spawn(...args);
    child.once("message", report.resolve);
    child.once("exit", () => report.reject(new Error("engine exited before reporting")));
    return child;
  } });
  t.after(() => engine.stop());
  await Promise.all(Array.from({ length: 24 }, () => engine.start()));
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], bin);
  const actual = await report.promise;
  assert.deepEqual(actual.args, ["--supervised"]);
  // Derive the reference from the running Node, including any job/container constraint
  // and the version-specific young generation. The fixture need not have 32 GiB.
  const constrained = process.constrainedMemory();
  const effectiveMemory = constrained > 0 && constrained < totalmem() ? constrained : totalmem();
  const memoryMiB = Math.floor(effectiveMemory / 2**20);
  const expected = execFileSync(process.execPath, [
    `--max-old-space-size=${Math.floor(memoryMiB / 2)}`, "-p", "require('node:v8').getHeapStatistics().heap_size_limit / 2**20",
  ], { env: { ...env, NODE_OPTIONS: actual.options }, encoding: "utf8" });
  assert.equal(actual.heap, Number(expected));
  assert.equal(actual.options, "--no-warnings --experimental-strip-types");
  assert.equal(actual.electron, undefined);
  assert.equal(env.ELECTRON_RUN_AS_NODE, "1");
  assert.deepEqual(await engine.stop(), { stopped: true, killed: false });
});
