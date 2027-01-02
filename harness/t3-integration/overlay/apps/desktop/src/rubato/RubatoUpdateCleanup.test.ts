// @effect-diagnostics nodeBuiltinImport:off globalDate:off -- A plain vitest file for a plain Electron-side helper.
import * as NodeFS from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { READY_MARKER, STALE_LOCK_MS, treeRemover } from "./RubatoBundleUnpack.ts";
import { cleanupRubatoUpdateLeftovers, isRubatoNsisTemp, NSIS_TEMP_MIN_AGE_MS, scheduleRubatoUpdateCleanup } from "./RubatoUpdateCleanup.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) NodeFS.rmSync(root, { recursive: true, force: true }); });

const NOW = Date.now();
const HOUR = 60 * 60_000;

function put(file: string, text = "x") {
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  NodeFS.writeFileSync(file, text);
}
/** Sets the change time of a folder and everything in it. */
function age(path: string, ms: number) {
  const when = new Date(NOW - ms);
  const walk = (at: string) => {
    if (NodeFS.lstatSync(at).isDirectory()) for (const name of NodeFS.readdirSync(at)) walk(NodePath.join(at, name));
    NodeFS.utimesSync(at, when, when);
  };
  walk(path);
}

function machine() {
  const root = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rb-cleanup-")));
  roots.push(root);
  const local = NodePath.join(root, "AppData", "Local");
  const rt = NodePath.join(local, "Rubato", "rt");
  const installDir = NodePath.join(local, "Programs", "Rubato");
  const temp = NodePath.join(root, "Temp");
  NodeFS.mkdirSync(rt, { recursive: true });
  NodeFS.mkdirSync(temp, { recursive: true });
  put(NodePath.join(installDir, "Rubato.exe"));
  const runtime = (hash: string) => {
    const dir = NodePath.join(rt, hash);
    put(NodePath.join(dir, "bundle.json"), "{}");
    put(NodePath.join(dir, READY_MARKER), "{}");
    return dir;
  };
  const run = (activeDir: string | null, alive: number[] = []) => cleanupRubatoUpdateLeftovers({
    env: { LOCALAPPDATA: local }, activeDir, installDir, tempDir: temp, now: () => NOW, isAlive: (pid) => alive.includes(pid),
  });
  return { root, local, rt, installDir, temp, runtime, run };
}

/** An NSIS work folder as an interrupted Rubato update leaves it. */
function rubatoNsisTemp(temp: string, name: string, folder: "7z-out" | "old-install", marker: string) {
  const dir = NodePath.join(temp, name);
  put(NodePath.join(dir, "app-64.7z"));
  put(NodePath.join(dir, "old-uninstaller.exe"));
  put(NodePath.join(dir, folder, "Rubato.exe"));
  put(NodePath.join(dir, folder, ...marker.split("/")));
  return dir;
}

describe("cleanupRubatoUpdateLeftovers: runtime folders", () => {
  it("removes earlier runtimes and dead unpacks, and keeps the active runtime and a running unpack", async () => {
    const m = machine();
    const active = m.runtime("aaaaaaaaaaaa");
    const old = m.runtime("bbbbbbbbbbbb");
    const deadStaging = NodePath.join(m.rt, ".staging-cccccccccccc-111");
    const liveStaging = NodePath.join(m.rt, ".staging-dddddddddddd-222");
    const oldStaging = NodePath.join(m.rt, ".staging-eeeeeeeeeeee-333");
    put(NodePath.join(deadStaging, "harness", "x.js"));
    put(NodePath.join(liveStaging, "harness", "x.js"));
    put(NodePath.join(oldStaging, "harness", "x.js"));
    age(oldStaging, STALE_LOCK_MS + 60_000);
    const deadLock = NodePath.join(m.rt, ".extract-cccccccccccc.lock");
    const liveLock = NodePath.join(m.rt, ".extract-dddddddddddd.lock");
    put(deadLock, JSON.stringify({ pid: 111, startedAt: NOW }));
    put(liveLock, JSON.stringify({ pid: 222, startedAt: NOW }));
    const trash = NodePath.join(m.rt, ".trash-ffffffffffff-1");
    put(NodePath.join(trash, "x"));
    const stranger = NodePath.join(m.rt, "notes.txt");
    put(stranger);

    const report = await m.run(active, [222, 333]);
    expect(NodeFS.existsSync(NodePath.join(active, "bundle.json"))).toBe(true);
    expect(NodeFS.existsSync(old)).toBe(false);
    expect(NodeFS.existsSync(deadStaging)).toBe(false);
    expect(NodeFS.existsSync(oldStaging)).toBe(true);
    expect(NodeFS.existsSync(liveStaging)).toBe(true);
    expect(NodeFS.existsSync(deadLock)).toBe(false);
    expect(NodeFS.existsSync(liveLock)).toBe(true);
    expect(NodeFS.existsSync(trash)).toBe(false);
    expect(NodeFS.existsSync(stranger)).toBe(true);
    expect(NodeFS.readdirSync(m.rt).filter((name) => name.startsWith(".trash-"))).toEqual([]);
    expect(report.failed).toEqual([]);
  });

  it("removes no runtime when it does not know which one is running", async () => {
    const m = machine();
    const a = m.runtime("aaaaaaaaaaaa");
    const b = m.runtime("bbbbbbbbbbbb");
    await m.run(null);
    expect(NodeFS.existsSync(a) && NodeFS.existsSync(b)).toBe(true);
  });
});

describe("cleanupRubatoUpdateLeftovers: WSL download cache", () => {
  it("reclaims expired replaced archives but not the current, recent, newer or partial downloads", async () => {
    const m = machine();
    const cache = NodePath.join(m.local, "Rubato", "wsl-runtime");
    const file = (digit: string) => NodePath.join(cache, `wsl-runtime-${digit.repeat(16)}.tar.gz`);
    const sidecar = NodePath.join(m.installDir, "resources", "wsl-runtime.tar.gz.sha256");
    const current = file("a"), stale = file("b"), fresh = file("c"), newer = file("d"), partial = stale + ".tmp-123";
    for (const f of [stale, fresh, newer, partial]) put(f);
    age(stale, 72 * HOUR); age(fresh, HOUR); age(newer, 26 * HOUR); age(partial, 72 * HOUR);
    put(sidecar, "a".repeat(64) + "\n");
    expect((await m.run(null)).removed).toEqual([]); // no current cached archive
    put(current); age(current, 36 * HOUR);
    put(sidecar, "invalid");
    expect((await m.run(null)).removed).toEqual([]);
    put(sidecar, "a".repeat(64) + "\n");
    expect((await m.run(null)).removed).toEqual([stale]);
    expect([current, fresh, newer, partial].every(f => NodeFS.existsSync(f))).toBe(true);
    expect(NodeFS.existsSync(stale)).toBe(false);
    age(current, HOUR / 2);
    expect((await m.run(null)).removed).toEqual([newer]); // now superseded, outside grace
    expect(NodeFS.existsSync(fresh)).toBe(true); // superseded, still within grace
  });
});

describe("cleanupRubatoUpdateLeftovers: the old runtime folder the installer moved aside", () => {
  it("removes .rubato-old-bundle-<pid>-<tick> beside the install folder, and nothing else there", async () => {
    const m = machine();
    const beside = NodePath.join(NodePath.dirname(m.installDir), ".rubato-old-bundle-4120-98765432");
    const second = NodePath.join(NodePath.dirname(m.installDir), ".rubato-old-bundle-77-1");
    put(NodePath.join(beside, "harness", "deep", "file.js"));
    put(NodePath.join(second, "bundle.json"));
    const neighbour = NodePath.join(NodePath.dirname(m.installDir), "OtherApp");
    put(NodePath.join(neighbour, "OtherApp.exe"));
    await m.run(null);
    expect(NodeFS.existsSync(beside)).toBe(false);
    expect(NodeFS.existsSync(second)).toBe(false);
    expect(NodeFS.existsSync(NodePath.join(neighbour, "OtherApp.exe"))).toBe(true);
    expect(NodeFS.existsSync(NodePath.join(m.installDir, "Rubato.exe"))).toBe(true);
  });
});

describe("cleanupRubatoUpdateLeftovers: NSIS work folders in %TEMP%", () => {
  it("removes an interrupted Rubato update's work folder once it is older than an hour", async () => {
    const m = machine();
    const extracted = rubatoNsisTemp(m.temp, "nsa1B2.tmp", "7z-out", "resources/rubato/bundle.json");
    const rollback = rubatoNsisTemp(m.temp, "nsZ9.tmp", "old-install", "Launch-Rubato.vbs");
    const archived = rubatoNsisTemp(m.temp, "ns0.tmp", "7z-out", "resources/rubato-bundle.json");
    for (const dir of [extracted, rollback, archived]) age(dir, HOUR + 60_000);
    expect([extracted, rollback, archived].map(isRubatoNsisTemp)).toEqual([true, true, true]);
    await m.run(null);
    expect([extracted, rollback, archived].map((dir) => NodeFS.existsSync(dir))).toEqual([false, false, false]);
  });

  it("keeps a Rubato work folder younger than an hour (an installer may still be running)", async () => {
    const m = machine();
    const young = rubatoNsisTemp(m.temp, "nsYoung.tmp", "7z-out", "resources/rubato/bundle.json");
    age(young, NSIS_TEMP_MIN_AGE_MS - 60_000);
    // An old top folder whose 7z-out is still being written counts as young.
    const busy = rubatoNsisTemp(m.temp, "nsBusy.tmp", "7z-out", "resources/rubato/bundle.json");
    age(busy, 3 * HOUR);
    NodeFS.utimesSync(NodePath.join(busy, "7z-out"), new Date(NOW - 60_000), new Date(NOW - 60_000));
    const report = await m.run(null);
    expect(NodeFS.existsSync(young)).toBe(true);
    expect(NodeFS.existsSync(busy)).toBe(true);
    expect(report.kept.map((entry) => entry.path)).toEqual(expect.arrayContaining([young, busy]));
  });

  it("never touches another program's NSIS folder, however old", async () => {
    const m = machine();
    const other = NodePath.join(m.temp, "nsOther.tmp");
    put(NodePath.join(other, "app-64.7z"));
    put(NodePath.join(other, "old-uninstaller.exe"));
    put(NodePath.join(other, "7z-out", "OtherApp.exe"));
    put(NodePath.join(other, "7z-out", "resources", "app.asar"));
    // Generic electron-builder files alone are not Rubato's.
    const generic = NodePath.join(m.temp, "nsGeneric.tmp");
    put(NodePath.join(generic, "app-64.7z"));
    put(NodePath.join(generic, "old-uninstaller.exe"));
    // An executable that happens to be called Rubato.exe, without anything only Rubato ships.
    const namesake = NodePath.join(m.temp, "nsNamesake.tmp");
    put(NodePath.join(namesake, "7z-out", "Rubato.exe"));
    put(NodePath.join(namesake, "7z-out", "resources", "app.asar"));
    // Rubato's files, but not an NSIS folder name.
    const misnamed = rubatoNsisTemp(m.temp, "nsis-cache", "7z-out", "resources/rubato/bundle.json");
    const misnamed2 = rubatoNsisTemp(m.temp, "ns1.tmp.bak", "7z-out", "resources/rubato/bundle.json");
    const plainFile = NodePath.join(m.temp, "nsFile.tmp");
    put(plainFile);
    for (const path of [other, generic, namesake, misnamed, misnamed2, plainFile]) age(path, 30 * 24 * HOUR);
    await m.run(null);
    for (const path of [other, generic, namesake, misnamed, misnamed2, plainFile]) expect(NodeFS.existsSync(path), path).toBe(true);
    expect(NodeFS.existsSync(NodePath.join(other, "7z-out", "OtherApp.exe"))).toBe(true);
  });

  it("does not follow a link named like an NSIS folder", async () => {
    if (process.platform === "win32") return;
    const m = machine();
    const real = rubatoNsisTemp(m.root, "elsewhere", "7z-out", "resources/rubato/bundle.json");
    age(real, 3 * HOUR);
    const link = NodePath.join(m.temp, "nsLink.tmp");
    NodeFS.symlinkSync(real, link);
    await m.run(null);
    expect(NodeFS.existsSync(NodePath.join(real, "7z-out", "Rubato.exe"))).toBe(true);
  });
});

describe("scheduleRubatoUpdateCleanup", () => {
  it("only runs on Windows", () => {
    expect(scheduleRubatoUpdateCleanup({ activeDir: null, platform: "darwin" })).toBe(false);
    expect(scheduleRubatoUpdateCleanup({ activeDir: null, platform: "linux" })).toBe(false);
  });
});

it("retires before the first paced batch, walks post-order and never follows a junction", async () => {
  const m = machine();
  const active = m.runtime("aaaaaaaaaaaa"), old = m.runtime("bbbbbbbbbbbb");
  for (let i = 0; i < 10; i++) put(NodePath.join(old, "nested", String(i)));
  NodeFS.symlinkSync(active, NodePath.join(old, "linked"), "junction");
  const pauses: number[] = [];
  const report = await cleanupRubatoUpdateLeftovers({
    env: { LOCALAPPDATA: m.local }, activeDir: active, installDir: m.installDir, tempDir: m.temp, platform: "win32",
    removal: { batchSize: 3, paceMs: 11, pause: async (ms) => {
      pauses.push(ms);
      expect(NodeFS.existsSync(old)).toBe(false);
      expect(NodeFS.readdirSync(m.rt).some((name) => name.startsWith(".trash-"))).toBe(true);
    } },
  });
  expect(pauses).toEqual([11, 11, 11, 11]);
  expect(report.failed).toEqual([]);
  expect(NodeFS.readdirSync(m.rt)).toEqual(["aaaaaaaaaaaa"]);
  expect(NodeFS.existsSync(NodePath.join(active, "bundle.json"))).toBe(true);
});

it("retries transient lstat and readdir failures on a retired tree", async () => {
  const m = machine();
  const old = m.runtime("cccccccccccc");
  const stat = vi.spyOn(NodeFS.promises, "lstat").mockRejectedValueOnce(Object.assign(new Error("busy"), { code: "EBUSY" }));
  const list = vi.spyOn(NodeFS.promises, "readdir").mockRejectedValueOnce(Object.assign(new Error("locked"), { code: "EACCES" }));
  syncBuiltinESMExports();
  try {
    await treeRemover("win32")(old);
    expect(stat.mock.calls.filter(([file]) => file === old)).toHaveLength(2);
    expect(list.mock.calls.filter(([file]) => file === old)).toHaveLength(2);
    expect(NodeFS.existsSync(old)).toBe(false);
  } finally {
    stat.mockRestore(); list.mockRestore(); syncBuiltinESMExports();
  }
});

it("bounds the default cleanup slice by elapsed time or batch entries, scaling down on low-spec hosts", async () => {
  const m = machine();
  for (const step of [0, 8]) {
    const old = m.runtime("dddddddddddd");
    // Root and its two markers already account for three visits.
    for (let i = 0; i < 126; i++) put(NodePath.join(old, `file-${i}`));
    const pauses: number[] = [];
    let elapsed = 0;
    await treeRemover("win32", {
      cores: 16, memory: 32 * 1024 ** 3,
      now: () => (elapsed += step), pause: async (ms) => { pauses.push(ms); },
    })(old);
    expect(pauses).toEqual(Array(step === 0 ? 1 : 64).fill(10));
  }
  const lowDir = m.runtime("eeeeeeeeeeee");
  for (let i = 0; i < 62; i++) put(NodePath.join(lowDir, `file-${i}`));
  const lowPauses: number[] = [];
  await treeRemover("win32", {
    cores: 4, memory: 8 * 1024 ** 3,
    now: () => 0, pause: async (ms) => { lowPauses.push(ms); },
  })(lowDir);
  expect(lowPauses).toEqual([25, 25]);
});
