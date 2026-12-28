// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off globalConsole:off -- A plain vitest file for a plain Electron-side helper.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeZlib from "node:zlib";
import { runtimeBaseDir, shortHash } from "./RubatoBundleUnpack.ts";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  attachPatchRenderer,
  bootPackagedRubato,
  createEngineLifecycle,
  ENGINE_STOP_MESSAGE,
  findBundleDir,
  isPackagedRubatoAt,
  killProcessTree,
  type EngineLifecycleDeps,
  type RubatoRuntimePaths,
  type RubatoRuntimePathsModule,
} from "./RubatoEngineLifecycle.ts";

// A stand-in for pi-server cli.mjs: it starts a child of its own (a worker, LiveKit, ...), writes
// both pids, records each IPC message, and ends on the stop message unless told to ignore it.
const FAKE_ENGINE = `
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
const worker = NodeChildProcess.spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
NodeFS.writeFileSync(process.env.FAKE_PIDS, JSON.stringify({ engine: process.pid, worker: worker.pid, args: process.argv.slice(2),
  runAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null, owner: process.env.RUBATO_ENGINE_OWNER ?? null }));
if (process.env.FAKE_MODE === "crash") process.exit(3);
process.on("message", (message) => {
  NodeFS.appendFileSync(process.env.FAKE_MESSAGES, JSON.stringify(message) + "\\n");
  if (process.env.FAKE_MODE === "stubborn") return;
  worker.kill("SIGKILL");
  process.exit(0);
});
setInterval(() => {}, 1000);
`;

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) NodeFS.rmSync(root, { recursive: true, force: true }); });

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const waitFor = async (check: () => boolean, ms = 5_000) => {
  for (const started = Date.now(); Date.now() - started < ms;) { if (check()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return check();
};

function fixture(mode: "normal" | "crash" | "stubborn" = "normal", calls: unknown = [], archived = false) {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rb-lifecycle-"));
  roots.push(root);
  let bundleDir = NodePath.join(root, "Resources", "rubato");
  NodeFS.mkdirSync(bundleDir, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(bundleDir, "bundle.json"), JSON.stringify({ version: "0.1.1", commit: "abc" }));
  if (archived) {
    const archive = NodeZlib.zstdCompressSync(NodeChildProcess.execFileSync("tar", ["-cf", "-", "-C", bundleDir, "bundle.json"]));
    const sha256 = NodeCrypto.createHash("sha256").update(archive).digest("hex");
    const resources = NodePath.dirname(bundleDir);
    NodeFS.writeFileSync(NodePath.join(resources, "rubato-bundle.tar.zst"), archive);
    NodeFS.writeFileSync(NodePath.join(resources, "rubato-bundle.json"), JSON.stringify({
      schema: 1, version: "0.1.1", commit: "abc", archive: "rubato-bundle.tar.zst", sha256,
    }));
    const base = runtimeBaseDir({ LOCALAPPDATA: root });
    NodeFS.mkdirSync(base, { recursive: true });
    const target = NodePath.join(base, shortHash(sha256));
    NodeFS.renameSync(bundleDir, target);
    bundleDir = target;
    NodeFS.writeFileSync(NodePath.join(target, "broken"), "bad");
  }
  const cli = NodePath.join(root, "fake-cli.mjs");
  NodeFS.writeFileSync(cli, archived ? `
    import { existsSync } from "node:fs";
    if (existsSync(process.env.RUBATO_BUNDLE_DIR + "/broken") || process.env.FAKE_MODE === "crash") {
      console.error("rubato-pi-server: Candidate stage payload hash mismatch: worker.mjs");
      process.exit(1);
    }
    ${FAKE_ENGINE}` : FAKE_ENGINE);
  const files = { pids: NodePath.join(root, "pids.json"), messages: NodePath.join(root, "messages.jsonl") };
  const paths: RubatoRuntimePaths = {
    mode: "packaged", bundleDir, manifest: { version: "0.1.1", commit: "abc" }, stateDir: NodePath.join(root, "home", ".rubato-pi"),
    agentDir: NodePath.join(root, "Alternate Profile", "agent"),
    harnessDir: NodePath.join(bundleDir, "harness"), piServerCli: cli, bridgeModule: NodePath.join(bundleDir, "harness", "t3-integration", "src", "bridge.mjs"),
  };
  const synced: unknown[] = [];
  const resolver: RubatoRuntimePathsModule = {
    resolveRuntimePaths: () => paths,
    packagedRuntimeEnv: () => ({ RUBATO_ENGINE_OWNER: "app", RUBATO_BUNDLE_DIR: bundleDir }),
    syncBundledAssets: async (value) => { synced.push(value); },
  };
  const spawned: string[][] = [];
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, FAKE_MODE: mode, FAKE_PIDS: files.pids, FAKE_MESSAGES: files.messages };
  if (archived) Object.assign(env, { LOCALAPPDATA: root, RUBATO_BUNDLE_DIR: bundleDir });
  const deps: EngineLifecycleDeps = {
    env, platform: process.platform, execPath: process.execPath, resourcesPath: NodePath.join(root, "Resources"),
    spawn: ((command: string, args: readonly string[], options: object) => { spawned.push([command, ...args]); return NodeChildProcess.spawn(command, args, options); }) as EngineLifecycleDeps["spawn"],
    loadResolver: async () => resolver,
    fetch: (async () => Response.json(calls)) as unknown as typeof fetch,
    killTree: killProcessTree,
    log: () => {},
    backoff: { initialMs: 20, maxMs: 80, maxFailures: 3, stableMs: 60_000 },
    stopTimeoutMs: 2_000,
    callCheckTimeoutMs: 500,
  };
  const pids = () => (NodeFS.existsSync(files.pids) ? JSON.parse(NodeFS.readFileSync(files.pids, "utf8")) as { engine: number; worker: number; args: string[]; runAsNode: string | null; owner: string | null } : null);
  const messages = () => (NodeFS.existsSync(files.messages) ? NodeFS.readFileSync(files.messages, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
  return { root, deps, env, spawned, synced, pids, messages, paths };
}

describe("the packaged app's engine", () => {
  it("does nothing in a source build without a bundle", async () => {
    const f = fixture();
    const lifecycle = createEngineLifecycle({ ...f.deps, resourcesPath: NodePath.join(f.root, "no-bundle") });
    expect(await lifecycle.prepare()).toBeNull();
    expect((await lifecycle.start()).status).toBe("dev");
    expect(f.spawned).toEqual([]);
    expect(await lifecycle.stop()).toEqual({ stopped: true, killed: false });
  });

  it("starts the bundled pi-server on the app's own Electron in Node mode and drains it on stop, leaving no process", async () => {
    const f = fixture();
    const lifecycle = createEngineLifecycle(f.deps);
    const state = await lifecycle.start();
    expect(state.status).toBe("running");
    expect(f.env.RUBATO_ENGINE_OWNER).toBe("app");
    expect(f.synced).toHaveLength(1);
    expect(await waitFor(() => f.pids() !== null)).toBe(true);
    const pids = f.pids()!;
    expect(f.spawned[0]).toEqual([process.execPath, f.paths.piServerCli, "--supervised"]);
    expect(pids.runAsNode).toBe("1");
    expect(pids.owner).toBe("app");
    expect(await lifecycle.stop({ drain: true })).toEqual({ stopped: true, killed: false });
    expect(f.messages()).toEqual([{ type: ENGINE_STOP_MESSAGE, now: false }]);
    expect(await waitFor(() => !alive(pids.engine) && !alive(pids.worker))).toBe(true);
    expect(lifecycle.state().status).toBe("stopped");
  });

  it("asks for an immediate stop when the drain is skipped", async () => {
    const f = fixture();
    const lifecycle = createEngineLifecycle(f.deps);
    await lifecycle.start();
    await waitFor(() => f.pids() !== null);
    await lifecycle.stop({ drain: false });
    expect(f.messages()).toEqual([{ type: ENGINE_STOP_MESSAGE, now: true }]);
  });

  it("kills an engine that does not end in time, with everything it started", async () => {
    const f = fixture("stubborn");
    const lifecycle = createEngineLifecycle(f.deps);
    await lifecycle.start();
    await waitFor(() => f.pids() !== null);
    const pids = f.pids()!;
    expect(await lifecycle.stop({ timeoutMs: 300 })).toEqual({ stopped: true, killed: true });
    expect(await waitFor(() => !alive(pids.engine) && !alive(pids.worker))).toBe(true);
  });

  it("force stops at once", async () => {
    const f = fixture("stubborn");
    const lifecycle = createEngineLifecycle(f.deps);
    await lifecycle.start();
    await waitFor(() => f.pids() !== null);
    const pids = f.pids()!;
    expect(await lifecycle.stop({ force: true })).toEqual({ stopped: true, killed: true });
    expect(f.messages()).toEqual([]);
    expect(await waitFor(() => !alive(pids.engine) && !alive(pids.worker))).toBe(true);
  });

  it("starts a crashed engine again with growing waits, and gives up after a bounded number", async () => {
    const f = fixture("crash");
    const lifecycle = createEngineLifecycle(f.deps);
    await lifecycle.start();
    expect(await waitFor(() => lifecycle.state().status === "failed", 5_000)).toBe(true);
    // The first start and maxFailures restarts; then none.
    expect(f.spawned).toHaveLength(4);
    expect(lifecycle.state().lastExit).toEqual({ code: 3, signal: null });
    await new Promise((r) => setTimeout(r, 200));
    expect(f.spawned).toHaveLength(4);
  });

  it("does not start again after a stop", async () => {
    const f = fixture();
    const lifecycle = createEngineLifecycle(f.deps);
    await lifecycle.start();
    await waitFor(() => f.pids() !== null);
    await lifecycle.stop();
    await new Promise((r) => setTimeout(r, 150));
    expect(f.spawned).toHaveLength(1);
  });
});

describe("the call guard", () => {
  it("refuses a restart while a companion call rings or is on", async () => {
    const f = fixture("normal", [{ id: "call-1", state: "live" }]);
    const lifecycle = createEngineLifecycle(f.deps);
    expect(await lifecycle.canRestartNow()).toBe(false);
    expect(await lifecycle.restartReadiness()).toEqual({ allowed: false, reason: "call", calls: 1 });
  });

  it("allows it with no call, or with no call service answering", async () => {
    expect(await createEngineLifecycle(fixture("normal", []).deps).canRestartNow()).toBe(true);
    const down = fixture();
    const lifecycle = createEngineLifecycle({ ...down.deps, fetch: (async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch });
    expect(await lifecycle.canRestartNow()).toBe(true);
  });

  it("asks the call service named by RUBATO_CALL_CONTROL", async () => {
    const f = fixture();
    const asked: string[] = [];
    f.env.RUBATO_CALL_CONTROL = "http://127.0.0.1:9/";
    const lifecycle = createEngineLifecycle({ ...f.deps, fetch: (async (url: string) => { asked.push(url); return Response.json([]); }) as unknown as typeof fetch });
    await lifecycle.canRestartNow();
    expect(asked).toEqual(["http://127.0.0.1:9/live"]);
  });
});

describe("packaged boot", () => {
  it("writes the provider wiring to the bundled bridge before the server starts, then migrates, then starts the engine", async () => {
    const f = fixture();
    const lifecycle = createEngineLifecycle(f.deps);
    const order: string[] = [];
    let settingsEnv: NodeJS.ProcessEnv = {};
    const boot = await bootPackagedRubato({
      serverSettingsPath: NodePath.join(f.root, "t3-home", "userdata", "settings.json"),
      lifecycle, env: f.env,
      runNode: async (script, env) => { order.push(`settings:${NodePath.basename(script)}`); settingsEnv = env; return 0; },
      migrate: async () => { order.push("migrate"); },
    });
    expect(boot.mode).toBe("packaged");
    // The settings are written before boot returns (before the server starts); the rest follows.
    expect(order[0]).toBe("settings:write-gui-settings.mjs");
    expect(settingsEnv.RUBATO_GUI_BRIDGE).toBe(f.paths.bridgeModule);
    expect(settingsEnv.RUBATO_GUI_T3_HOME).toBe(NodePath.join(f.root, "t3-home"));
    expect(settingsEnv.RUBATO_GUI_DESCRIPTOR).toBe(NodePath.join(f.paths.agentDir, "server", "connection.json"));
    expect(f.env.RUBATO_T3_STATE_DIR).toBe(NodePath.join(f.root, "t3-home", "userdata"));
    expect((await boot.engineStarted)?.status).toBe("running");
    expect(order).toEqual(["settings:write-gui-settings.mjs", "migrate"]);
    await lifecycle.stop({ force: true });
  });

  it("hands the resolved runtime to onBooted after the settings are written", async () => {
    const f = fixture();
    const lifecycle = createEngineLifecycle(f.deps);
    const order: string[] = [];
    const booted: unknown[] = [];
    const boot = await bootPackagedRubato({
      serverSettingsPath: NodePath.join(f.root, "t3-home", "userdata", "settings.json"), lifecycle, env: f.env,
      runNode: async () => { order.push("settings"); return 0; },
      onBooted: (paths) => { order.push("booted"); booted.push(paths); },
    });
    expect(boot.mode).toBe("packaged");
    expect(order).toEqual(["settings", "booted"]);
    expect(booted).toEqual([f.paths]);
    await boot.engineStarted;
    await lifecycle.stop({ force: true });
  });

  it("does nothing in a source build", async () => {
    const f = fixture();
    const lifecycle = createEngineLifecycle({ ...f.deps, resourcesPath: undefined });
    let ran = false;
    const boot = await bootPackagedRubato({ serverSettingsPath: "/x/userdata/settings.json", lifecycle, env: {},
      runNode: async () => { ran = true; return 0; }, migrate: async () => { ran = true; } });
    expect(boot.mode).toBe("dev");
    expect(await boot.engineStarted).toBeNull();
    expect(ran).toBe(false);
  });
});

describe("a Windows build's runtime archive", () => {
  function archived(ready: boolean) {
    const root = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rb-archived-")));
    roots.push(root);
    const resources = NodePath.join(root, "resources");
    NodeFS.mkdirSync(resources, { recursive: true });
    const sha256 = "ab".repeat(32);
    NodeFS.writeFileSync(NodePath.join(resources, "rubato-bundle.json"), JSON.stringify({
      schema: 1, archive: "rubato-bundle.tar.zst", version: "0.1.44", commit: "c0ffee", sha256 }));
    const env: NodeJS.ProcessEnv = { LOCALAPPDATA: NodePath.join(root, "AppData", "Local") };
    const dir = NodePath.join(root, "AppData", "Local", "Rubato", "rt", sha256.slice(0, 12));
    if (ready) {
      NodeFS.mkdirSync(dir, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(dir, "bundle.json"), "{}");
      NodeFS.writeFileSync(NodePath.join(dir, ".rubato-bundle-ready.json"), JSON.stringify({ schema: 1, sha256 }));
    }
    return { resources, env, dir };
  }

  it("counts as a packaged app before RUBATO_BUNDLE_DIR is set, unpacked or not yet", () => {
    const fresh = archived(false);
    expect(isPackagedRubatoAt(fresh.env, fresh.resources)).toBe(true);
    expect(findBundleDir(fresh.env, fresh.resources)).toBeNull();
    const unpacked = archived(true);
    expect(unpacked.env.RUBATO_BUNDLE_DIR).toBeUndefined();
    expect(isPackagedRubatoAt(unpacked.env, unpacked.resources)).toBe(true);
    expect(findBundleDir(unpacked.env, unpacked.resources)).toBe(unpacked.dir);
  });

  it("is not mistaken for one in a source build", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rb-plain-"));
    roots.push(root);
    expect(isPackagedRubatoAt({}, root)).toBe(false);
    expect(isPackagedRubatoAt({}, undefined)).toBe(false);
  });
});

it.each(["normal", "crash"] as const)("repairs a stage failure just once when the replacement runs in %s mode", async (mode) => {
  const f = fixture(mode, [], true);
  const log: string[] = [];
  const lifecycle = createEngineLifecycle({ ...f.deps, log: (line) => log.push(line) });
  try {
    await lifecycle.start();
    if (mode === "normal") {
      expect(await waitFor(() => f.pids() !== null)).toBe(true);
      expect(lifecycle.state()).toMatchObject({ failures: 0, status: "running" });
      expect(f.spawned).toHaveLength(2);
    } else {
      expect(await waitFor(() => lifecycle.state().status === "failed")).toBe(true);
      expect(f.spawned).toHaveLength(f.deps.backoff.maxFailures + 2);
    }
    expect(log.filter((line) => line.includes("self-heal re-extracting"))).toHaveLength(1);
    expect(NodeFS.readFileSync(NodePath.join(f.paths.agentDir, "logs", "pi-server.log"), "utf8")).toContain("self-heal re-extracting");
  } finally { await lifecycle.stop(); }
});

it("does not interpret a previous boot's error as a new stage failure", async () => {
  const f = fixture("normal", [], true);
  const logDir = NodePath.join(f.paths.agentDir, "logs");
  NodeFS.mkdirSync(logDir, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(logDir, "pi-server.log"), "rubato-pi-server: Candidate stage payload hash mismatch: old.mjs\n");
  NodeFS.writeFileSync(f.paths.piServerCli, "process.exit(1);");
  const lifecycle = createEngineLifecycle({ ...f.deps, backoff: { ...f.deps.backoff, maxFailures: 0 } });
  await lifecycle.start();
  expect(await waitFor(() => lifecycle.state().status === "failed")).toBe(true);
  expect(f.spawned).toHaveLength(1);
  expect(NodeFS.existsSync(NodePath.join(f.paths.bundleDir!, "broken"))).toBe(true);
});

it("keeps the existing directory and stops if the repair archive is corrupt", async () => {
  const f = fixture("normal", [], true);
  NodeFS.writeFileSync(NodePath.join(f.deps.resourcesPath!, "rubato-bundle.tar.zst"), "broken");
  const lifecycle = createEngineLifecycle(f.deps);
  await lifecycle.start();
  expect(await waitFor(() => lifecycle.state().status === "failed")).toBe(true);
  expect(f.spawned).toHaveLength(1);
  expect(NodeFS.existsSync(NodePath.join(f.paths.bundleDir!, "broken"))).toBe(true);
  expect(NodeFS.readFileSync(NodePath.join(f.paths.agentDir, "logs", "pi-server.log"), "utf8")).toContain("self-heal failed");
});

it("confirms only a loaded main renderer after its boot placeholder is gone", async () => {
  const main = "t3://desktop/";
  let url = "about:blank";
  let healthy = false;
  let rendered = false;
  let loaded = () => {};
  let checks = 0;
  attachPatchRenderer({
    getURL: () => url, isDestroyed: () => false,
    on: (_, listener) => { loaded = listener; },
    executeJavaScript: async code => {
      checks++;
      expect(code).toContain("boot-shell");
      return rendered;
    },
  }, main, { pending: true, rendererReady: () => { healthy = true; } });
  loaded();
  expect(checks).toBe(0);
  url = main;
  loaded();
  expect(checks).toBe(1);
  expect(healthy).toBe(false);
  rendered = true;
  expect(await waitFor(() => healthy)).toBe(true);
});
