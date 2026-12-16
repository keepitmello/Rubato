import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

// Bringing up the Cua Driver daemon, kept apart from Electron so its decisions can be tested.

export interface CuaDaemonHost {
  /** `cua-driver status` reaches a daemon. */
  running(): Promise<boolean>;
  /** Pids of the CuaDriver.app `serve` processes alive now. */
  servePids(): Promise<number[]>;
  /** Launch CuaDriver.app through LaunchServices. */
  open(): Promise<void>;
  kill(pid: number): void;
  sleep(ms: number): Promise<void>;
}

async function until(check: () => Promise<boolean>, host: CuaDaemonHost, waitMs: number, stepMs: number) {
  for (let waited = 0; ; waited += stepMs) {
    if (await check()) return true;
    if (waited >= waitMs) return false;
    await host.sleep(stepMs);
  }
}

/**
 * Starts the daemon and reports whether the CLI reaches it afterwards.
 *
 * A CuaDriver.app instance can outlive its socket: another `cua-driver serve` replaced the socket
 * file and pid file, then exited. Every call then says "not running", and `open` only reactivates
 * the unreachable instance instead of starting a new one, so the state never heals by itself.
 * When the daemon still does not answer, the instances that were alive before this launch are
 * those unreachable ones: stop them and launch again. One that appeared after the launch may
 * still be starting on a busy machine, so it is left alone.
 */
export async function startCuaDaemon(host: CuaDaemonHost, waitMs = 10_000, stepMs = 250) {
  const before = await host.servePids();
  await host.open();
  if (await until(() => host.running(), host, waitMs, stepMs)) return true;
  const alive = new Set(await host.servePids());
  const stuck = before.filter((pid) => alive.has(pid));
  if (stuck.length === 0) return false;
  for (const pid of stuck) host.kill(pid);
  await until(async () => (await host.servePids()).every((pid) => !stuck.includes(pid)), host, 3_000, stepMs);
  await host.open();
  return until(() => host.running(), host, waitMs, stepMs);
}

// Use the worker's exact lock: checking whether a job is live before taking a lock races startup.
export async function repairRegistration(lockPath: string, confirm: () => Promise<boolean>,
  diagnosed: () => Promise<boolean>, repair: () => Promise<void>) {
  if (!await diagnosed() || !await confirm()) return false;
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(lockPath);
  try {
    try { db.exec("PRAGMA busy_timeout = 0; BEGIN IMMEDIATE"); }
    catch { throw new Error("Wait for desktop control to finish before repairing registration."); }
    if (!await diagnosed()) return false;
    await repair();
    return true;
  } finally { db.close(); }
}

export interface CuaAutoUpdateHost {
  readonly appVersion: string;
  readonly statePath: string;
  readonly lockPath: string;
  installed(): Promise<boolean>;
  checkUpdate(): Promise<{ updateAvailable: boolean } | null>;
  applyUpdate(): Promise<void>;
  ensureRunning(): Promise<void>;
}

export type CuaAutoUpdateOutcome =
  | "not-installed"
  | "already-synced"
  | "check-failed"
  | "up-to-date"
  | "busy"
  | "updated"
  | "failed";

function readSyncedVersion(statePath: string): string | null {
  try {
    const value = readFileSync(statePath, "utf8").trim();
    return value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

function writeSyncedVersion(statePath: string, version: string) {
  mkdirSync(path.dirname(statePath), { recursive: true, mode: 0o700 });
  const temp = `${statePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temp, `${version}\n`, { mode: 0o600 });
  try {
    renameSync(temp, statePath);
  } finally {
    rmSync(temp, { force: true });
  }
}

// Keep an already-installed Cua Driver up to date once per Rubato app version upgrade,
// without installing it for users who never opted in or interrupting a live desktop job.
export async function syncCuaDriverWithAppUpdate(host: CuaAutoUpdateHost): Promise<CuaAutoUpdateOutcome> {
  if (!await host.installed()) return "not-installed";
  const version = host.appVersion.trim();
  if (version && readSyncedVersion(host.statePath) === version) {
    await host.ensureRunning();
    return "already-synced";
  }
  const check = await host.checkUpdate().catch(() => null);
  if (!check) {
    await host.ensureRunning();
    return "check-failed";
  }
  if (!check.updateAvailable) {
    if (version) writeSyncedVersion(host.statePath, version);
    await host.ensureRunning();
    return "up-to-date";
  }
  mkdirSync(path.dirname(host.lockPath), { recursive: true, mode: 0o700 });
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(host.lockPath);
  let locked = false;
  let updated = false;
  try {
    try {
      db.exec("PRAGMA busy_timeout = 0; BEGIN IMMEDIATE");
      locked = true;
    } catch {
      return "busy";
    }
    await host.applyUpdate();
    updated = true;
  } catch {
    return "failed";
  } finally {
    db.close();
    if (locked && !updated) await host.ensureRunning().catch(() => undefined);
  }
  if (version) writeSyncedVersion(host.statePath, version);
  await host.ensureRunning();
  return "updated";
}
