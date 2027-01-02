// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalFetch:off globalDate:off globalConsole:off -- A plain Electron-side helper, outside the Effect runtime.
// The packaged Rubato app owns its engine. It starts the bundled pi-server on bundled Node
// or Electron in Node mode, restarts it on a crash, and stops it (draining running tool calls first)
// when the person quits or an update installs. A source checkout keeps its own engine wiring: in
// dev mode nothing here starts anything.
//
// Where things are is decided once, by harness/rubato-pi/src/runtime-paths.mjs inside the bundle;
// this file only finds the bundle and loads that resolver from it.
//
// The engine runs with `--supervised` (pi-server cli.mjs): it waits for the profile lock while an
// older engine still drains, and takes the stop over the IPC channel opened here, which works on
// Windows too. If the app dies the channel closes and the engine drains and ends on its own.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { openInstalledWindowsPatch, type WindowsPatchSession } from "../updates/RubatoFastPatch.ts";
import { ARCHIVE_MANIFEST, archiveInput, planArchivedBundle, unpackArchivedBundle } from "./RubatoBundleUnpack.ts";

/** What runtime-paths.mjs answers for a bundle (only the parts used here). */
export interface RubatoRuntimePaths {
  readonly mode: "packaged" | "dev";
  readonly bundleDir: string | null;
  readonly manifest: { readonly version: string; readonly commit: string } | null;
  readonly stateDir: string;
  readonly agentDir: string;
  readonly harnessDir: string;
  readonly piServerCli: string;
  readonly bridgeModule: string;
}

export interface RubatoRuntimePathsModule {
  readonly resolveRuntimePaths: (options: { env: NodeJS.ProcessEnv; resourcesPath?: string }) => RubatoRuntimePaths;
  readonly packagedRuntimeEnv: (paths: RubatoRuntimePaths, options?: { env: NodeJS.ProcessEnv }) => Record<string, string>;
  readonly syncBundledAssets: (paths: RubatoRuntimePaths, options?: { platform?: NodeJS.Platform }) => Promise<unknown>;
}

export type EngineStatus = "dev" | "idle" | "starting" | "running" | "backoff" | "stopping" | "stopped" | "failed";

export interface EngineState {
  readonly status: EngineStatus;
  readonly pid: number | null;
  /** Consecutive starts that ended before they ran `stableMs`. */
  readonly failures: number;
  readonly lastExit: { readonly code: number | null; readonly signal: string | null } | null;
}

export interface StopOptions {
  /** Wait for running tool calls to reach the drain gate (default true). False skips that wait. */
  readonly drain?: boolean;
  /** Kill the engine and everything in its process group now, without a drain. */
  readonly force?: boolean;
  /** How long a stop waits for the engine before it kills it (default: the engine's own stop limit + 10 s). */
  readonly timeoutMs?: number;
}

export interface StopResult {
  readonly stopped: boolean;
  /** The engine had to be killed: it did not end within `timeoutMs`, or `force` asked for it. */
  readonly killed: boolean;
}

export interface RestartReadiness {
  readonly allowed: boolean;
  /** Why not: a companion call is ringing or on (call-agent GET /live). */
  readonly reason: "call" | null;
  readonly calls: number;
}

export interface EngineLifecycleDeps {
  readonly env: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  readonly execPath: string;
  readonly resourcesPath: string | undefined;
  readonly spawn: typeof NodeChildProcess.spawn;
  readonly loadResolver: (bundleDir: string) => Promise<RubatoRuntimePathsModule>;
  readonly fetch: typeof globalThis.fetch;
  readonly killTree: (pid: number, platform: NodeJS.Platform) => void;
  readonly log: (line: string) => void;
  readonly backoff: { readonly initialMs: number; readonly maxMs: number; readonly maxFailures: number; readonly stableMs: number };
  /** The engine's own stop limit (pi-server engine-stop.mjs STOP_LIMIT_MS) plus a margin. */
  readonly stopTimeoutMs: number;
  readonly callCheckTimeoutMs: number;
}

export const BUNDLE_DIR_ENV = "RUBATO_BUNDLE_DIR";
export const ENGINE_STOP_MESSAGE = "rubato:engine-stop";
export const DEFAULT_CALL_CONTROL = "http://127.0.0.1:18790";

/**
 * The bundle folder of a packaged app, or null: RUBATO_BUNDLE_DIR, else `<resources>/rubato` with its
 * bundle.json, else a Windows build's runtime archive once it is completely unpacked
 * (RubatoBundleUnpack.ts), as harness/rubato-pi/src/runtime-paths.mjs resolves it.
 */
export function findBundleDir(env: NodeJS.ProcessEnv, resourcesPath: string | undefined): string | null {
  const pinned = env[BUNDLE_DIR_ENV];
  if (typeof pinned === "string" && pinned.trim() !== "") return NodePath.resolve(pinned);
  if (!resourcesPath) return null;
  const candidate = NodePath.join(resourcesPath, "rubato");
  if (NodeFS.existsSync(NodePath.join(candidate, "bundle.json"))) return candidate;
  try {
    const plan = planArchivedBundle({ env, resourcesPath });
    return plan.kind === "ready" ? plan.bundleDir : null;
  } catch { return null; }
}

/**
 * Whether these resources are a packaged Rubato: a bundle findBundleDir finds, or a Windows build's
 * runtime archive, also before its first launch unpacked it (the updater and the tray ask before that).
 */
export function isPackagedRubatoAt(env: NodeJS.ProcessEnv, resourcesPath: string | undefined): boolean {
  if (findBundleDir(env, resourcesPath) !== null) return true;
  return !!resourcesPath && NodeFS.existsSync(NodePath.join(resourcesPath, ARCHIVE_MANIFEST));
}

/** Kills a process and its children: the process group on macOS and Linux, `taskkill /T` on Windows. */
export function killProcessTree(pid: number, platform: NodeJS.Platform): void {
  if (platform === "win32") {
    NodeChildProcess.execFile("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true }, () => {});
    return;
  }
  try { process.kill(-pid, "SIGKILL"); } catch { /* the group is gone */ }
  try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
}

/** Whether `done` settles within `ms`; the timer goes away either way, so it never holds the process up. */
async function settlesWithin(done: Promise<void>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), ms); timer.unref?.(); });
  try { return await Promise.race([done.then(() => true as const), timeout]); }
  finally { clearTimeout(timer); }
}

export interface EngineLifecycle {
  /** Packaged: resolves the bundle, syncs its prompts and skills, and puts the bundle's environment into `env`. Null in dev mode. */
  readonly prepare: () => Promise<RubatoRuntimePaths | null>;
  readonly start: () => Promise<EngineState>;
  readonly stop: (options?: StopOptions) => Promise<StopResult>;
  readonly restartReadiness: () => Promise<RestartReadiness>;
  readonly canRestartNow: () => Promise<boolean>;
  readonly state: () => EngineState;
}

// Electron's pointer-compressed V8 cannot use a larger heap even with --max-old-space-size.
// Use the release's own Node, never a PATH lookup. Set a ceiling, not a reservation, on
// the shared engine alone; NODE_OPTIONS would also raise it for every spawned tool.
export function engineLaunch(deps: EngineLifecycleDeps, memoryBytes = NodeOS.totalmem()) {
  const node = deps.platform === "win32" && deps.resourcesPath
    ? NodePath.join(deps.resourcesPath, "engine", "node.exe") : undefined;
  const env: NodeJS.ProcessEnv = { ...deps.env, NODE_OPTIONS: `${deps.env.NODE_OPTIONS ?? ""} --experimental-strip-types`.trim() };
  const flags: string[] = [];
  if (!node || !NodeFS.existsSync(node)) {
    env.ELECTRON_RUN_AS_NODE = "1";
    return { command: deps.execPath, flags, env };
  }
  delete env.ELECTRON_RUN_AS_NODE;
  env.RUBATO_ENGINE_NODE = node;
  // Node 24's V8 HeapSizeFromPhysicalMemory starts with RAM / 4 * (sizeof(void*) / 4)
  // before capping old space at 4 GiB. Keep that x64 sizing rule without the cap.
  // On Windows Node 24 uses total physical memory, not the free RAM at app launch.
  if (!/--max[-_](?:old[-_]space|heap)[-_]size(?:[-_]percentage)?\b/.test(env.NODE_OPTIONS ?? "")) {
    const profile = env.RUBATO_PERF_PROFILE;
    const tiny = profile !== "normal" && memoryBytes <= 4 * 1024 ** 3;
    const small = profile === "constrained" || (profile !== "normal" && memoryBytes <= 8 * 1024 ** 3);
    flags.push(`--max-old-space-size-percentage=${tiny ? 25 : small ? 30 : 50}`);
  }
  return { command: node, flags, env };
}

function stageFailureSince(file: string, offset: number): string | undefined {
  try {
    const fd = NodeFS.openSync(file, "r");
    try {
      const end = NodeFS.fstatSync(fd).size;
      const start = Math.max(offset, end - 64 * 1024);
      if (end <= start) return;
      const tail = Buffer.alloc(end - start);
      const count = NodeFS.readSync(fd, tail, 0, tail.length, start);
      return tail.toString("utf8", 0, count).match(/(?:Candidate stage (?:payload hash mismatch|is missing|payload escaped runtime)|Invalid candidate stage payload record)[^\r\n]*/)?.[0];
    } finally { NodeFS.closeSync(fd); }
  } catch { return; }
}

export function createEngineLifecycle(deps: EngineLifecycleDeps): EngineLifecycle {
  let preparing: Promise<RubatoRuntimePaths | null> | undefined;
  let child: NodeChildProcess.ChildProcess | null = null;
  let exited: Promise<void> = Promise.resolve();
  let status: EngineStatus = "idle";
  let failures = 0;
  let repairAttempted = false;
  let repairing = false;
  let lastExit: EngineState["lastExit"] = null;
  let wanted = false;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;

  const state = (): EngineState => ({ status, pid: child?.pid ?? null, failures, lastExit });

  const prepare = () => {
    preparing ??= (async () => {
      const bundleDir = findBundleDir(deps.env, deps.resourcesPath);
      if (!bundleDir) { status = "dev"; return null; }
      const resolver = await deps.loadResolver(bundleDir);
      const resolved = resolver.resolveRuntimePaths({ env: { ...deps.env, [BUNDLE_DIR_ENV]: bundleDir } });
      // Every process the app starts from here on (the T3 server, the engine, what they start)
      // finds the bundle the same way.
      Object.assign(deps.env, resolver.packagedRuntimeEnv(resolved, { env: deps.env }));
      const assetStart = performance.now();
      try { await resolver.syncBundledAssets(resolved, { platform: deps.platform }); }
      catch (error) { deps.log(`rubato engine: syncing bundled prompts and skills failed: ${String(error)}`); }
      if (deps.platform === "win32") deps.log(JSON.stringify({ event: "rubato.update", phase: "assets", ms: Math.round(performance.now() - assetStart) }));
      return resolved;
    })();
    return preparing;
  };

  const spawnEngine = (resolved: RubatoRuntimePaths) => {
    const logDir = NodePath.join(resolved.agentDir, "logs");
    NodeFS.mkdirSync(resolved.stateDir, { recursive: true, mode: 0o700 });
    NodeFS.mkdirSync(logDir, { recursive: true, mode: 0o700 });
    const logFile = NodePath.join(logDir, "pi-server.log");
    const sink = NodeFS.openSync(logFile, "a", 0o600);
    let logStart: number;
    const startedAt = Date.now();
    let spawned: NodeChildProcess.ChildProcess;
    try {
      logStart = NodeFS.fstatSync(sink).size;
      const { command, flags, env } = engineLaunch(deps);
      spawned = deps.spawn(command, [...flags, resolved.piServerCli, "--supervised"], {
        cwd: resolved.stateDir,
        // Its own process group off Windows, so a forced stop reaches what the engine started.
        detached: deps.platform !== "win32",
        windowsHide: true,
        stdio: ["ignore", sink, sink, "ipc"],
        env,
      });
    } finally { NodeFS.closeSync(sink); }
    child = spawned;
    status = "running";
    deps.log(`rubato engine: started pid ${spawned.pid ?? "?"} from ${resolved.piServerCli}`);
    exited = new Promise<void>((resolve) => {
      let done = false;
      const finish = (code: number | null, signal: string | null) => {
        if (done) return;
        done = true;
        if (child === spawned) child = null;
        lastExit = { code, signal };
        // Whatever the engine left in its group goes with it.
        if (spawned.pid && deps.platform !== "win32") {
          try { process.kill(-spawned.pid, "SIGKILL"); } catch { /* nothing left */ }
        }
        resolve();
        if (!wanted) { status = "stopped"; return; }
        const quick = Date.now() - startedAt < deps.backoff.stableMs;
        if (quick && !repairAttempted && deps.resourcesPath && resolved.bundleDir) {
          const reason = stageFailureSince(logFile, logStart);
          if (reason) {
            const resourcesPath = deps.resourcesPath;
            // prepare() pins the bundle. Recompute the archive target independently:
            // never replace a custom RUBATO_BUNDLE_DIR with the app's archive.
            const env = { ...deps.env, [BUNDLE_DIR_ENV]: undefined };
            try {
              const plan = planArchivedBundle({ env, resourcesPath });
              if (plan.kind !== "none" && !NodePath.relative(plan.bundleDir, resolved.bundleDir)) {
                repairAttempted = repairing = true;
                status = "starting";
                const report = (message: string) => {
                  const line = `rubato engine: self-heal ${message}`;
                  deps.log(line);
                  try { NodeFS.appendFileSync(logFile, `${line}\n`); } catch { /* console still available */ }
                };
                report(`re-extracting ${plan.bundleDir}: ${reason}`);
                void unpackArchivedBundle({ ...plan, kind: "unpack", baseDir: NodePath.dirname(plan.bundleDir),
                  archivePath: archiveInput(resourcesPath, plan.manifest) }, { forceFresh: true, skipDonor: true })
                  .then(() => {
                    repairing = false;
                    failures = 0;
                    if (wanted && !child) spawnEngine(resolved);
                  }).catch((error) => {
                    repairing = false;
                    status = wanted ? "failed" : "stopped";
                    report(`failed: ${String(error)}`);
                  });
                return;
              }
            } catch (error) { deps.log(`rubato engine: cannot plan repair: ${String(error)}`); }
          }
        }
        failures = quick ? failures + 1 : 1;
        if (failures > deps.backoff.maxFailures) {
          status = "failed";
          deps.log(`rubato engine: ended ${failures} times in a row (last code ${code}, signal ${signal}); not starting it again`);
          return;
        }
        const delay = Math.min(deps.backoff.maxMs, deps.backoff.initialMs * 2 ** (failures - 1));
        status = "backoff";
        deps.log(`rubato engine: ended unexpectedly (code ${code}, signal ${signal}); starting again in ${delay} ms`);
        restartTimer = setTimeout(() => {
          restartTimer = null;
          if (wanted && !child) spawnEngine(resolved);
        }, delay);
      };
      spawned.once("exit", finish);
      spawned.once("error", (error) => { deps.log(`rubato engine: ${error.message}`); finish(null, null); });
    });
  };

  const start = async (): Promise<EngineState> => {
    const resolved = await prepare();
    if (!resolved) return state();
    wanted = true;
    if (status === "failed") failures = 0;
    if (!child && !restartTimer && !repairing) { status = "starting"; spawnEngine(resolved); }
    return state();
  };

  const stop = async (options: StopOptions = {}): Promise<StopResult> => {
    wanted = false;
    if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
    const running = child;
    if (!running || running.pid === undefined) {
      if (status !== "dev") status = "stopped";
      return { stopped: true, killed: false };
    }
    status = "stopping";
    const pid = running.pid;
    const kill = () => deps.killTree(pid, deps.platform);
    if (options.force) {
      kill();
      await exited;
      return { stopped: true, killed: true };
    }
    const now = options.drain === false;
    let asked = false;
    if (running.connected) {
      try { asked = running.send({ type: ENGINE_STOP_MESSAGE, now }); } catch { asked = false; }
    }
    if (!asked && deps.platform !== "win32") {
      running.kill("SIGTERM");
      if (now) running.kill("SIGTERM");
    } else if (!asked) {
      kill();
    }
    const timeoutMs = options.timeoutMs ?? (now ? 15_000 : deps.stopTimeoutMs);
    if (await settlesWithin(exited, timeoutMs)) return { stopped: true, killed: false };
    deps.log(`rubato engine: did not stop within ${timeoutMs} ms; killing it`);
    kill();
    await settlesWithin(exited, 5_000);
    return { stopped: child === null, killed: true };
  };

  const restartReadiness = async (): Promise<RestartReadiness> => {
    const base = (deps.env.RUBATO_CALL_CONTROL ?? DEFAULT_CALL_CONTROL).replace(/\/+$/, "");
    try {
      const response = await deps.fetch(`${base}/live`, { signal: AbortSignal.timeout(deps.callCheckTimeoutMs) });
      if (!response.ok) return { allowed: true, reason: null, calls: 0 };
      const live: unknown = await response.json();
      const calls = Array.isArray(live) ? live.length : 0;
      return calls > 0 ? { allowed: false, reason: "call", calls } : { allowed: true, reason: null, calls: 0 };
    } catch {
      // No call service answering means no call is on: it runs inside the engine.
      return { allowed: true, reason: null, calls: 0 };
    }
  };

  return {
    prepare,
    start,
    stop,
    restartReadiness,
    canRestartNow: async () => (await restartReadiness()).allowed,
    state,
  };
}

const ENGINE_STOP_LIMIT_MS = 180_000;

let shared: EngineLifecycle | undefined;

/** The app's own lifecycle (Electron main), created on first use. */
export function rubatoEngineLifecycle(): EngineLifecycle {
  shared ??= createEngineLifecycle({
    env: process.env,
    platform: process.platform,
    execPath: process.execPath,
    resourcesPath: (process as { resourcesPath?: string }).resourcesPath,
    spawn: NodeChildProcess.spawn,
    loadResolver: async (bundleDir) =>
      (await import(/* @vite-ignore */ NodeURL.pathToFileURL(NodePath.join(bundleDir, "harness", "rubato-pi", "src", "runtime-paths.mjs")).href)) as RubatoRuntimePathsModule,
    fetch: globalThis.fetch,
    killTree: killProcessTree,
    log: (line) => console.log(`${new Date().toISOString()} ${line}`),
    backoff: { initialMs: 1_000, maxMs: 30_000, maxFailures: 6, stableMs: 60_000 },
    stopTimeoutMs: ENGINE_STOP_LIMIT_MS + 10_000,
    callCheckTimeoutMs: 1_500,
  });
  return shared;
}

/** Packaged app: prepares the bundle and starts its engine. Dev mode: does nothing and reports `dev`. */
export const startBundledEngine = (): Promise<EngineState> => rubatoEngineLifecycle().start();
/** Stops the bundled engine (drained by default) and waits until it ended. Safe to call when none runs. */
export const stopBundledEngine = (options?: StopOptions): Promise<StopResult> => rubatoEngineLifecycle().stop(options);
/** False while a companion call is ringing or on: no update or restart may take the engine down then. */
export const canRestartNow = (): Promise<boolean> => rubatoEngineLifecycle().canRestartNow();
/** Like canRestartNow, with the reason and how many calls hold it, for a message to the person. */
export const restartReadiness = (): Promise<RestartReadiness> => rubatoEngineLifecycle().restartReadiness();
/** Whether this app runs from a packaged bundle (and so owns its engine). */
export const isPackagedRubato = (): boolean =>
  isPackagedRubatoAt(process.env, (process as { resourcesPath?: string }).resourcesPath);

export interface PackagedBootOptions {
  /** The T3 server's settings file (<t3 home>/userdata/settings.json). */
  readonly serverSettingsPath: string;
  readonly lifecycle?: EngineLifecycle;
  /** Removes the checkout-era launchd jobs (RubatoLegacyMigration.ts); macOS account home only. */
  readonly migrate?: () => Promise<unknown>;
  /** Runs `node <script>` on the app's Electron with `env`; resolves with its exit code. */
  readonly runNode?: (script: string, env: NodeJS.ProcessEnv) => Promise<number | null>;
  readonly env?: NodeJS.ProcessEnv;
  /** After the bundle resolved and the engine was asked to start, e.g. to clean up old runtimes. */
  readonly onBooted?: (paths: RubatoRuntimePaths) => void;
}

export interface PackagedBoot {
  readonly mode: "packaged" | "dev";
  /** Settles once the legacy jobs are gone and the engine was started. */
  readonly engineStarted: Promise<EngineState | null>;
}

function runNodeScript(script: string, env: NodeJS.ProcessEnv): Promise<number | null> {
  return new Promise((resolve) => {
    const resourcesPath = (process as { resourcesPath?: string }).resourcesPath;
    const bundledNode = process.platform === "win32" && resourcesPath
      ? NodePath.join(resourcesPath, "engine", "node.exe")
      : undefined;
    const useBundledNode = Boolean(bundledNode && NodeFS.existsSync(bundledNode));
    const childEnv: NodeJS.ProcessEnv = useBundledNode ? { ...env } : { ...env, ELECTRON_RUN_AS_NODE: "1" };
    if (useBundledNode) delete childEnv.ELECTRON_RUN_AS_NODE;
    const child = NodeChildProcess.spawn(useBundledNode ? bundledNode! : process.execPath, [script], {
      env: childEnv,
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true,
    });
    let stderr = "";
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      if (stderr.length < 4096) stderr += chunk.slice(0, 4096 - stderr.length);
    });
    const timer = setTimeout(() => { child.kill(); }, 60_000);
    timer.unref?.();
    child.once("exit", (code) => {
      clearTimeout(timer);
      if (code !== 0 && stderr.trim()) {
        console.error(`rubato: ${NodePath.basename(script)} stderr: ${stderr.trim()}`);
      }
      resolve(code);
    });
    child.once("error", (err) => {
      clearTimeout(timer);
      console.error(`rubato: ${NodePath.basename(script)} failed to spawn: ${err.message}`);
      resolve(null);
    });
  });
}

export function ownsGuiHome(home: string | undefined, t3Home: string, paths = NodePath) {
  if (!home || !paths.isAbsolute(home)) return false;
  const rel = paths.relative(home, t3Home);
  return !paths.isAbsolute(rel) && !rel.startsWith("..");
}

// A stamp from a successful run of this exact bundle keeps the writer the only
// authority for migrations, model ordering and defaults. Never trust paths alone.
async function ensureGuiSettings(options: PackagedBootOptions, paths: RubatoRuntimePaths, env: NodeJS.ProcessEnv) {
  const dir = NodePath.dirname(options.serverSettingsPath);
  const stamp = NodePath.join(dir, ".rubato-wiring");
  const integration = NodePath.join(paths.harnessDir, "t3-integration");
  const snapshot = async () => {
    const text = await NodeFS.promises.readFile(options.serverSettingsPath, "utf8");
    const config = JSON.parse(text)?.providerInstances?.rubato?.config;
    if (!paths.manifest || config?.bridgeModule !== env.RUBATO_GUI_BRIDGE ||
        config?.descriptorPath !== env.RUBATO_GUI_DESCRIPTOR || config?.catalogueCwd !== env.RUBATO_GUI_CATALOGUE) return;
    const revision = await NodeFS.promises.readFile(NodePath.join(dir, ".rubato-gui-settings"), "utf8");
    const key = NodeCrypto.createHash("sha256").update(JSON.stringify([paths.manifest, revision, text])).digest("hex");
    return { key, agy: config.agyBinaryPath };
  };
  try {
    const saved = await snapshot();
    if (saved && await NodeFS.promises.readFile(stamp, "utf8") === saved.key) {
      // CLI discovery and repair of the user's AGY assets still run on a warm boot.
      const lead = await import(/* @vite-ignore */ NodeURL.pathToFileURL(NodePath.join(integration, "agy-lead.mjs")).href);
      const home = lead.agyHome(env);
      const owned = ownsGuiHome(home, env.RUBATO_GUI_T3_HOME!);
      const agy = owned ? await lead.findAgy(env) : undefined;
      if ((agy ?? undefined) === saved.agy) {
        if (agy) {
          await NodeFS.promises.access(NodePath.join(dir, ".rubato-agy-lead"));
          await lead.installLeadAgent(home, undefined, { env });
          await lead.installLeadSkills(home);
          await lead.installLeadMcp(home);
        }
        return;
      }
    }
  } catch { /* Missing stamp, changed installation or failed repair: use the full writer. */ }
  const code = await (options.runNode ?? runNodeScript)(NodePath.join(integration, "write-gui-settings.mjs"), env);
  if (code !== 0) {
    console.error(`rubato: writing the app's Rubato provider settings failed (exit ${code})`);
    return;
  }
  try {
    const saved = await snapshot();
    if (saved) await NodeFS.promises.writeFile(stamp, saved.key);
  } catch { /* A cache miss next time is harmless. */ }
}

/**
 * Before the T3 server starts: in a packaged app, resolve the bundle (its environment then reaches
 * the server), and write the server's Rubato provider wiring to the bundle's bridge
 * (write-gui-settings.mjs keeps the person's own choices). Then, without holding the window up,
 * remove the checkout-era launchd jobs and start the bundled engine. Dev mode does nothing.
 */
export async function bootPackagedRubato(options: PackagedBootOptions): Promise<PackagedBoot> {
  const lifecycle = options.lifecycle ?? rubatoEngineLifecycle();
  const env = options.env ?? process.env;
  const bootStart = performance.now();
  const paths = await lifecycle.prepare();
  if (!paths) return { mode: "dev", engineStarted: Promise.resolve(null) };
  const stateDir = NodePath.dirname(options.serverSettingsPath);
  const t3Home = NodePath.dirname(stateDir);
  // The engine resolves AGY accounts from the app's settings, including when
  // the app uses a state directory outside the default user profile.
  env.RUBATO_T3_STATE_DIR = stateDir;
  const settingsEnv: NodeJS.ProcessEnv = {
    ...env,
    RUBATO_GUI_T3_HOME: t3Home,
    RUBATO_GUI_BRIDGE: paths.bridgeModule,
    RUBATO_GUI_DESCRIPTOR: NodePath.join(paths.agentDir, "server", "connection.json"),
    RUBATO_GUI_CATALOGUE: NodePath.dirname(paths.stateDir),
  };
  const settingsStart = performance.now();
  await ensureGuiSettings(options, paths, settingsEnv);
  if (process.platform === "win32") console.info(JSON.stringify({ event: "rubato.update", phase: "boot-prepared",
    settingsMs: Math.round(performance.now() - settingsStart), ms: Math.round(performance.now() - bootStart) }));
  const engineStarted = (async () => {
    try { await options.migrate?.(); } catch (error) { console.error(`rubato migration: ${String(error)}`); }
    return lifecycle.start();
  })();
  const patch = currentRubatoPatch();
  if (patch?.pending && patch.bundleDir === paths.bundleDir) {
    const rpc = engineStarted.then(async (engine) => {
      if (!engine?.pid) throw new Error("No supervised engine");
      await verifyPatchEngine(paths, engine.pid, lifecycle.state, options.serverSettingsPath);
    });
    void patch.confirm(rpc).catch(() => console.warn("rubato: fast patch did not pass startup health checks"));
  }
  try { options.onBooted?.(paths); } catch (error) { console.error(`rubato: after boot: ${String(error)}`); }
  return { mode: "packaged", engineStarted };
}

let patchSession: WindowsPatchSession | undefined;
export const currentRubatoPatch = () => patchSession;

/** This runs once, after DesktopClerk has acquired the lock, before any bundle resolution. */
export async function initializeRubatoPatch(app: Pick<Electron.App, "isPackaged" | "hasSingleInstanceLock" | "getVersion">) {
  if (process.platform !== "win32" || process.arch !== "x64" || !app.isPackaged || !app.hasSingleInstanceLock()) return;
  const resources = process.resourcesPath;
  // The native backend inherits this environment. Never inherit another launch's signed version.
  process.env.RUBATO_EFFECTIVE_VERSION = app.getVersion();
  if (!NodeFS.existsSync(NodePath.join(resources, ARCHIVE_MANIFEST))) return;
  // A relaunch can inherit a pin from the previous process. It must not override this launch's decision.
  delete process.env[BUNDLE_DIR_ENV];
  try {
    patchSession = await openInstalledWindowsPatch(resources, app.getVersion());
    if (patchSession.bundleDir) process.env[BUNDLE_DIR_ENV] = patchSession.bundleDir;
    process.env.RUBATO_EFFECTIVE_VERSION = patchSession.fastPatch.effectiveVersion;
  } catch (error) {
    const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    console.warn(`rubato: fixed-shell verification unavailable (${detail}); using the installed runtime and installer`);
  }
}

/** The connecting splash and the HTML boot placeholder are not a healthy renderer. */
export function attachPatchRenderer(contents: Pick<Electron.WebContents, "getURL" | "isDestroyed" | "executeJavaScript"> & {
  on(event: "did-finish-load", listener: () => void): unknown;
}, applicationUrl: string, patch: Pick<WindowsPatchSession, "pending" | "rendererReady"> | undefined = currentRubatoPatch()) {
  if (!patch?.pending) return;
  const target = new URL(applicationUrl);
  const isMain = () => {
    if (contents.isDestroyed()) return false;
    const url = new URL(contents.getURL());
    return url.protocol === target.protocol && url.host === target.host;
  };
  contents.on("did-finish-load", () => {
    void (async () => {
      for (let i = 0; i < 240 && isMain(); i++) {
        if (await contents.executeJavaScript('Boolean(document.querySelector("#root > :not(#boot-shell)") && !document.getElementById("boot-shell"))') === true) {
          if (isMain()) patch.rendererReady();
          return;
        }
        await sleep(500);
      }
    })().catch(() => {}); // navigation or a crashed renderer leaves this boot unconfirmed
  });
}

// Probe through the selected bridge with the same standalone Node and module-resolution flags
// as the engine. Do not discover/start another profile if this one fails to answer.
const PATCH_RPC = `
  import { readFile } from 'node:fs/promises';
  const { RubatoPiBridge } = await import(process.argv[1]);
  const bridge = new RubatoPiBridge({ descriptorPath: process.argv[2], instanceId: 'rubato',
    findEngine: async file => JSON.parse(await readFile(file, 'utf8')) });
  try {
    const value = await bridge.viaInventory(client => client.catalogue(process.cwd()), { replay: false });
    if (!Array.isArray(value?.models)) throw new Error('Invalid catalogue response');
    process.stdout.write('rubato-rpc-ok');
  } finally { await bridge.close(); }
`;

export async function verifyPatchEngine(paths: RubatoRuntimePaths, pid: number, state: () => EngineState,
  settingsPath: string, node = NodePath.join(process.resourcesPath, "engine", "node.exe"), timeoutMs = 120_000) {
  const server = NodePath.join(paths.agentDir, "server");
  const descriptor = NodePath.join(server, "connection.json");
  const json = async (file: string) => JSON.parse(await NodeFS.promises.readFile(file, "utf8"));
  const wired = (await json(settingsPath))?.providerInstances?.rubato?.config;
  if (!paths.bundleDir || wired?.bridgeModule !== paths.bridgeModule || wired?.descriptorPath !== descriptor) {
    throw new Error("Wrong bridge configuration");
  }
  const root = await NodeFS.promises.realpath(NodePath.join(paths.bundleDir, "engine", "pi"));
  const ownsEngine = async () => {
    const owner = await json(NodePath.join(server, "owner.pid"));
    const lock = await NodeFS.promises.stat(NodePath.join(server, "owner.lock"), { bigint: true });
    const connection = await json(descriptor);
    return owner.pid === pid && owner.lockIno === String(lock.ino) && owner.lockBirthNs === String(lock.birthtimeNs) &&
      connection.runtimeRoot === root && state().pid === pid && state().status === "running";
  };
  const deadline = Date.now() + timeoutMs;
  while (state().pid === pid && Date.now() < deadline) {
    if (await ownsEngine().catch(() => false)) {
      const { stdout } = await promisify(NodeChildProcess.execFile)(node,
        ["--input-type=module", "-e", PATCH_RPC, NodeURL.pathToFileURL(paths.bridgeModule).href, descriptor],
        { cwd: paths.stateDir, windowsHide: true, timeout: Math.max(1, deadline - Date.now()), encoding: "utf8",
          env: { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --experimental-strip-types`.trim() } });
      if (stdout.endsWith("rubato-rpc-ok") && await ownsEngine()) return;
      break;
    }
    await sleep(500);
  }
  throw new Error("The selected engine did not answer RPC");
}
