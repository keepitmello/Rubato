// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off globalConsole:off -- Plain pre-ready Electron helper, outside the Effect runtime.
// Protects older Windows machines from full-OS freezes caused by GPU driver hangs/TDR or
// startup crashes right after an update. Must run before `app.whenReady()` so
// `app.disableHardwareAcceleration()` takes effect.
//
// How it works:
//   1. Before `whenReady`, reads `<userData>/rubato-boot-guard.json`.
//   2. If the previous launch never reached the healthy mark (hard freeze / forced reboot
//      during startup) on a newly updated version, or failed twice in a row, or hit repeated
//      GPU process crashes, enables `softwareFallback` and disables hardware acceleration.
//   3. Marks the current boot as pending; clears the pending flag after `healthyAfterMs`
//      (default 25s) or on clean `before-quit`.
//   4. Explicit `RUBATO_DISABLE_GPU=1` always forces software rendering; `RUBATO_DISABLE_GPU=0`
//      forces hardware acceleration back on and clears `softwareFallback`.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export const BOOT_GUARD_FILENAME = "rubato-boot-guard.json";
export const DEFAULT_HEALTHY_AFTER_MS = 25_000;

export interface WindowsBootGuardState {
  readonly version: string;
  readonly lastHealthyVersion: string | null;
  readonly pendingBoot: boolean;
  readonly startedAt: number;
  readonly consecutiveBootFailures: number;
  readonly gpuCrashCount: number;
  readonly softwareFallback: boolean;
  readonly reason: string | null;
}

export interface BootGuardElectronApp {
  getVersion(): string;
  disableHardwareAcceleration(): void;
  readonly commandLine?: { appendSwitch(switchName: string, value?: string): void };
  on(event: "child-process-gone", listener: (event: unknown, details: { readonly type?: string; readonly reason?: string }) => void): unknown;
  once(event: "before-quit", listener: () => void): unknown;
  removeListener?(event: string, listener: (...args: any[]) => void): unknown;
}

export interface BootGuardOptions {
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => number;
  readonly healthyAfterMs?: number;
  readonly log?: (line: string) => void;
  readonly cores?: number;
  readonly memoryBytes?: number;
}

export interface BootGuardResult {
  readonly hardwareAccelerationDisabled: boolean;
  readonly reason: string | null;
  readonly markHealthy: () => void;
  readonly dispose: () => void;
}

function parseGpuOverride(value: string | undefined): boolean | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === "1" || normalized === "true" || normalized === "yes") return true;
  if (normalized === "0" || normalized === "false" || normalized === "no") return false;
  return null;
}

function readGuardState(filePath: string): WindowsBootGuardState | null {
  try {
    const raw = JSON.parse(NodeFS.readFileSync(filePath, "utf8")) as Partial<WindowsBootGuardState>;
    if (!raw || typeof raw !== "object") return null;
    return {
      version: typeof raw.version === "string" ? raw.version : "",
      lastHealthyVersion: typeof raw.lastHealthyVersion === "string" ? raw.lastHealthyVersion : null,
      pendingBoot: raw.pendingBoot === true,
      startedAt: typeof raw.startedAt === "number" && Number.isFinite(raw.startedAt) ? raw.startedAt : 0,
      consecutiveBootFailures:
        typeof raw.consecutiveBootFailures === "number" && Number.isSafeInteger(raw.consecutiveBootFailures) && raw.consecutiveBootFailures >= 0
          ? raw.consecutiveBootFailures
          : 0,
      gpuCrashCount:
        typeof raw.gpuCrashCount === "number" && Number.isSafeInteger(raw.gpuCrashCount) && raw.gpuCrashCount >= 0
          ? raw.gpuCrashCount
          : 0,
      softwareFallback: raw.softwareFallback === true,
      reason: typeof raw.reason === "string" ? raw.reason : null,
    };
  } catch {
    return null;
  }
}

function writeGuardState(filePath: string, state: WindowsBootGuardState): void {
  try {
    NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true, mode: 0o700 });
    const temp = `${filePath}.${process.pid}.tmp`;
    NodeFS.writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    try {
      NodeFS.renameSync(temp, filePath);
    } catch {
      // Windows may briefly lock the destination; overwrite in place as fallback.
      NodeFS.writeFileSync(filePath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
      try { NodeFS.rmSync(temp, { force: true }); } catch { /* best effort */ }
    }
  } catch {
    // Never block app startup if userData is temporarily read-only.
  }
}

function disableGpu(app: BootGuardElectronApp): void {
  app.disableHardwareAcceleration();
  app.commandLine?.appendSwitch("disable-gpu-compositing");
}

export function applyRubatoWindowsBootGuard(
  app: BootGuardElectronApp,
  userDataPath: string,
  options: BootGuardOptions = {},
): BootGuardResult {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now;
  const healthyAfterMs = options.healthyAfterMs ?? DEFAULT_HEALTHY_AFTER_MS;
  const log = options.log ?? ((line: string) => console.log(`${new Date().toISOString()} ${line}`));
  const filePath = NodePath.join(userDataPath, BOOT_GUARD_FILENAME);
  const override = parseGpuOverride(env.RUBATO_DISABLE_GPU);

  if (override === true) {
    disableGpu(app);
    log("rubato boot-guard: hardware acceleration disabled via RUBATO_DISABLE_GPU=1");
    return { hardwareAccelerationDisabled: true, reason: "env-override", markHealthy: () => {}, dispose: () => {} };
  }

  if (platform !== "win32") {
    return { hardwareAccelerationDisabled: false, reason: null, markHealthy: () => {}, dispose: () => {} };
  }

  const version = app.getVersion();
  const previous = readGuardState(filePath);
  const lastHealthyVersion = previous?.lastHealthyVersion ?? null;
  const cores = options.cores ?? NodeOS.availableParallelism();
  const memoryBytes = options.memoryBytes ?? NodeOS.totalmem();
  const lowSpecWindows = memoryBytes <= 4 * 1024 ** 3 || cores <= 2;

  let consecutiveBootFailures = previous?.consecutiveBootFailures ?? 0;
  let gpuCrashCount = previous?.gpuCrashCount ?? 0;
  let softwareFallback = previous?.softwareFallback ?? false;
  let reason = previous?.reason ?? null;

  if (override === false) {
    softwareFallback = false;
    consecutiveBootFailures = 0;
    gpuCrashCount = 0;
    reason = null;
  } else if (lowSpecWindows) {
    softwareFallback = true;
    reason = reason ?? "low-spec-windows";
  } else if (previous?.pendingBoot) {
    consecutiveBootFailures += 1;
    const postUpdateFirstBoot = Boolean(lastHealthyVersion && previous.version && lastHealthyVersion !== previous.version);
    if (postUpdateFirstBoot || consecutiveBootFailures >= 2) {
      softwareFallback = true;
      reason = postUpdateFirstBoot ? "boot-freeze-after-update" : "repeated-boot-failure";
    }
  }

  if (softwareFallback) {
    disableGpu(app);
    log(`rubato boot-guard: enabling software rendering fallback (${reason ?? "saved"})`);
  }

  let state: WindowsBootGuardState = {
    version,
    lastHealthyVersion,
    pendingBoot: true,
    startedAt: now(),
    consecutiveBootFailures,
    gpuCrashCount,
    softwareFallback,
    reason,
  };
  writeGuardState(filePath, state);

  let settled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const markHealthy = () => {
    if (settled) return;
    settled = true;
    if (timer) { clearTimeout(timer); timer = null; }
    state = {
      ...state,
      lastHealthyVersion: version,
      pendingBoot: false,
      consecutiveBootFailures: 0,
    };
    writeGuardState(filePath, state);
  };

  const onChildProcessGone = (_event: unknown, details: { readonly type?: string; readonly reason?: string }) => {
    if (details?.type !== "GPU" || details?.reason === "clean-exit") return;
    const nextCrashes = state.gpuCrashCount + 1;
    const triggerFallback = nextCrashes >= 2 || state.softwareFallback;
    state = {
      ...state,
      gpuCrashCount: nextCrashes,
      softwareFallback: triggerFallback,
      reason: triggerFallback ? (state.reason ?? "gpu-process-crash") : state.reason,
    };
    writeGuardState(filePath, state);
    if (triggerFallback) {
      log(`rubato boot-guard: recorded GPU crash #${nextCrashes}; next launch will use software rendering`);
    }
  };

  const onBeforeQuit = () => {
    markHealthy();
  };

  app.on("child-process-gone", onChildProcessGone);
  app.once("before-quit", onBeforeQuit);

  if (healthyAfterMs > 0) {
    timer = setTimeout(markHealthy, healthyAfterMs);
    timer.unref?.();
  }

  const dispose = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    app.removeListener?.("child-process-gone", onChildProcessGone);
    app.removeListener?.("before-quit", onBeforeQuit);
  };

  return {
    hardwareAccelerationDisabled: softwareFallback,
    reason: softwareFallback ? reason : null,
    markHealthy,
    dispose,
  };
}
