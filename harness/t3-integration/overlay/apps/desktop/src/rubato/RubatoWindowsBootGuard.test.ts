// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off globalConsole:off -- Plain vitest unit test for RubatoWindowsBootGuard.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  applyRubatoWindowsBootGuard,
  BOOT_GUARD_FILENAME,
  type BootGuardElectronApp,
} from "./RubatoWindowsBootGuard.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) NodeFS.rmSync(root, { recursive: true, force: true });
});

function makeMockApp(version: string) {
  let disabled = false;
  const switches: string[] = [];
  const listeners = new Map<string, Set<(...args: any[]) => void>>();
  const app: BootGuardElectronApp = {
    getVersion: () => version,
    disableHardwareAcceleration: () => { disabled = true; },
    commandLine: { appendSwitch: (name) => { switches.push(name); } },
    on(event, listener) {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
    },
    once(event, listener) {
      const wrapped = (...args: any[]) => {
        listeners.get(event)?.delete(wrapped);
        listener(...args);
      };
      app.on(event as "child-process-gone", wrapped);
    },
    removeListener(event, listener) {
      listeners.get(event)?.delete(listener);
    },
  };
  const emit = (event: string, ...args: any[]) => {
    for (const fn of [...(listeners.get(event) ?? [])]) fn(...args);
  };
  return { app, emit, isDisabled: () => disabled, switches };
}

describe("RubatoWindowsBootGuard", () => {
  it("stays idle on non-Windows unless RUBATO_DISABLE_GPU=1 is explicitly set", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rb-guard-"));
    roots.push(dir);
    const mac = makeMockApp("0.1.50");
    const res = applyRubatoWindowsBootGuard(mac.app, dir, { platform: "darwin", env: {}, log: () => {} });
    expect(res.hardwareAccelerationDisabled).toBe(false);
    expect(mac.isDisabled()).toBe(false);
    expect(NodeFS.existsSync(NodePath.join(dir, BOOT_GUARD_FILENAME))).toBe(false);

    const forced = makeMockApp("0.1.50");
    const forcedRes = applyRubatoWindowsBootGuard(forced.app, dir, {
      platform: "darwin",
      env: { RUBATO_DISABLE_GPU: "1" },
      log: () => {},
    });
    expect(forcedRes.hardwareAccelerationDisabled).toBe(true);
    expect(forcedRes.reason).toBe("env-override");
    expect(forced.isDisabled()).toBe(true);
    expect(forced.switches).toContain("disable-gpu-compositing");
  });

  it("enables software fallback after a hard freeze on the first boot of a new version", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rb-guard-"));
    roots.push(dir);

    // 1. Old version boots and becomes healthy.
    const v1 = makeMockApp("0.1.49");
    const g1 = applyRubatoWindowsBootGuard(v1.app, dir, {
      platform: "win32", env: {}, healthyAfterMs: 0, cores: 8, memoryBytes: 16 * 1024 ** 3, log: () => {},
    });
    expect(g1.hardwareAccelerationDisabled).toBe(false);
    g1.markHealthy();
    g1.dispose();

    // 2. Updated version starts, freezes the OS before healthy (never calls markHealthy or before-quit).
    const v2Freeze = makeMockApp("0.1.50");
    const g2 = applyRubatoWindowsBootGuard(v2Freeze.app, dir, {
      platform: "win32", env: {}, healthyAfterMs: 0, cores: 8, memoryBytes: 16 * 1024 ** 3, log: () => {},
    });
    expect(g2.hardwareAccelerationDisabled).toBe(false);
    g2.dispose();

    // 3. Next launch after forced reboot automatically disables hardware acceleration.
    const v2Recover = makeMockApp("0.1.50");
    const g3 = applyRubatoWindowsBootGuard(v2Recover.app, dir, {
      platform: "win32", env: {}, healthyAfterMs: 0, cores: 8, memoryBytes: 16 * 1024 ** 3, log: () => {},
    });
    expect(g3.hardwareAccelerationDisabled).toBe(true);
    expect(g3.reason).toBe("boot-freeze-after-update");
    expect(v2Recover.isDisabled()).toBe(true);
    expect(v2Recover.switches).toContain("disable-gpu-compositing");
    g3.markHealthy();
    g3.dispose();

    // 4. Subsequent launch keeps software fallback until explicitly cleared with RUBATO_DISABLE_GPU=0.
    const v2Next = makeMockApp("0.1.50");
    const g4 = applyRubatoWindowsBootGuard(v2Next.app, dir, {
      platform: "win32", env: {}, healthyAfterMs: 0, cores: 8, memoryBytes: 16 * 1024 ** 3, log: () => {},
    });
    expect(g4.hardwareAccelerationDisabled).toBe(true);
    g4.dispose();

    const v2Reset = makeMockApp("0.1.50");
    const g5 = applyRubatoWindowsBootGuard(v2Reset.app, dir, {
      platform: "win32",
      env: { RUBATO_DISABLE_GPU: "0" },
      healthyAfterMs: 0,
      cores: 8,
      memoryBytes: 16 * 1024 ** 3,
      log: () => {},
    });
    expect(g5.hardwareAccelerationDisabled).toBe(false);
    expect(v2Reset.isDisabled()).toBe(false);
    g5.dispose();
  });

  it("enables software fallback on next launch after repeated GPU process crashes", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rb-guard-"));
    roots.push(dir);

    const first = makeMockApp("0.1.50");
    const g1 = applyRubatoWindowsBootGuard(first.app, dir, {
      platform: "win32", env: {}, healthyAfterMs: 0, cores: 8, memoryBytes: 16 * 1024 ** 3, log: () => {},
    });
    first.emit("child-process-gone", {}, { type: "GPU", reason: "crashed" });
    first.emit("child-process-gone", {}, { type: "GPU", reason: "crashed" });
    g1.markHealthy();
    g1.dispose();

    const second = makeMockApp("0.1.50");
    const g2 = applyRubatoWindowsBootGuard(second.app, dir, {
      platform: "win32", env: {}, healthyAfterMs: 0, cores: 8, memoryBytes: 16 * 1024 ** 3, log: () => {},
    });
    expect(g2.hardwareAccelerationDisabled).toBe(true);
    expect(g2.reason).toBe("gpu-process-crash");
    expect(second.isDisabled()).toBe(true);
    g2.dispose();
  });

  it("proactively disables hardware acceleration on first boot for <=4 GiB RAM or <=2 core Windows machines", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rb-guard-low-"));
    roots.push(dir);

    const lowRam = makeMockApp("0.1.50");
    const gRam = applyRubatoWindowsBootGuard(lowRam.app, dir, {
      platform: "win32", env: {}, healthyAfterMs: 0, cores: 4, memoryBytes: 4 * 1024 ** 3, log: () => {},
    });
    expect(gRam.hardwareAccelerationDisabled).toBe(true);
    expect(gRam.reason).toBe("low-spec-windows");
    expect(lowRam.isDisabled()).toBe(true);
    gRam.dispose();

    const lowCpu = makeMockApp("0.1.50");
    const gCpu = applyRubatoWindowsBootGuard(lowCpu.app, dir, {
      platform: "win32", env: {}, healthyAfterMs: 0, cores: 2, memoryBytes: 8 * 1024 ** 3, log: () => {},
    });
    expect(gCpu.hardwareAccelerationDisabled).toBe(true);
    expect(gCpu.reason).toBe("low-spec-windows");
    gCpu.dispose();

    // Explicit RUBATO_DISABLE_GPU=0 still overrides proactive software fallback.
    const forcedOn = makeMockApp("0.1.50");
    const gOn = applyRubatoWindowsBootGuard(forcedOn.app, dir, {
      platform: "win32", env: { RUBATO_DISABLE_GPU: "0" }, healthyAfterMs: 0, cores: 2, memoryBytes: 4 * 1024 ** 3, log: () => {},
    });
    expect(gOn.hardwareAccelerationDisabled).toBe(false);
    gOn.dispose();
  });
});
