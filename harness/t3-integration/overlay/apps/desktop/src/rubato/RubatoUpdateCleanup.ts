// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off globalConsole:off -- A plain Electron-side helper, outside the Effect runtime.
// What Windows installs and updates leave behind, removed quietly a few minutes after Rubato has
// started (never on the way to the window, never fatal):
//
//   1. `%LOCALAPPDATA%\Rubato\rt\`: runtime folders of earlier versions (RubatoBundleUnpack.ts),
//      unpacks that died half way (`.staging-*`), their locks (`.extract-*.lock`) and `.trash-*`.
//      A folder is renamed aside before it is deleted, so a half-deleted runtime never still looks
//      ready, and one some process still has open (Windows refuses the rename) stays for next time.
//   2. The old `resources\rubato` the installer moved aside instead of deleting it file by file:
//      `<install folder>\..\.rubato-old-bundle-<pid>-<tick>` (packaging/installer.nsh customCheckAppRunning).
//   3. NSIS work folders (`%TEMP%\nsXXXX.tmp`) an interrupted Rubato install or update left, about
//      680 MB each: only folders older than an hour that hold Rubato's own files (Rubato.exe plus
//      a file only Rubato ships). Another program's installer folder is never touched.
//   4. Superseded WSL runtime downloads that could not be retired during the 24-hour grace period.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { WSL_ARCHIVE_FILENAME, wslCacheDir } from "./RubatoWslArchive.ts";
import {
  checkedPacks, generationName, isProcessAlive, packName, packStore, PACK_RECEIPT,
  READY_MARKER, type RemovalBudget, runtimeBaseDir, STALE_LOCK_MS, treeRemover, withPackLock,
} from "./RubatoBundleUnpack.ts";

/** An NSIS work folder younger than this may belong to an installer that is still running. */
export const NSIS_TEMP_MIN_AGE_MS = 60 * 60_000;
export const NSIS_TEMP_NAME = /^ns[A-Za-z0-9]+\.tmp$/i;
export const OLD_BUNDLE_PREFIX = ".rubato-old-bundle-";
/** Where an NSIS install keeps the app it is installing (Nsis7z) and the one it replaces (rollback copy). */
const NSIS_APP_FOLDERS = ["7z-out", "old-install"];
/** Files only Rubato ships, next to Rubato.exe in such a folder. */
const RUBATO_ONLY_FILES = [
  "resources/rubato/bundle.json",
  "resources/rubato-bundle.json",
  "resources/rubato-bundle.tar.zst",
  "Launch-Rubato.vbs",
];

export interface CleanupReport {
  readonly removed: string[];
  readonly kept: Array<{ readonly path: string; readonly reason: string }>;
  readonly failed: Array<{ readonly path: string; readonly error: string }>;
}

export interface CleanupOptions {
  readonly env: NodeJS.ProcessEnv;
  /** The runtime this app runs from (RUBATO_BUNDLE_DIR); null when unknown, then no runtime folder is removed. */
  readonly activeDir: string | null;
  /** The folder Rubato.exe is in (`$INSTDIR`). */
  readonly installDir: string;
  readonly tempDir?: string;
  readonly home?: string;
  readonly now?: () => number;
  readonly isAlive?: (pid: number) => boolean;
  readonly platform?: NodeJS.Platform;
  readonly removal?: RemovalBudget;
}

const isFile = (file: string) => { try { return NodeFS.statSync(file).isFile(); } catch { return false; } };

async function realDirectory(path: string): Promise<NodeFS.Stats | null> {
  try {
    const stat = await NodeFSP.lstat(path);
    return stat.isDirectory() && !stat.isSymbolicLink() ? stat : null;
  } catch { return null; }
}

async function list(dir: string): Promise<string[]> {
  try { return await NodeFSP.readdir(dir); } catch { return []; }
}

const samePath = (a: string, b: string, platform: NodeJS.Platform) =>
  platform === "win32" ? NodePath.resolve(a).toLowerCase() === NodePath.resolve(b).toLowerCase() : NodePath.resolve(a) === NodePath.resolve(b);

/** Whether an NSIS work folder holds a Rubato install: Rubato.exe and a file only Rubato ships, side by side. */
export function isRubatoNsisTemp(dir: string): boolean {
  return NSIS_APP_FOLDERS.some((folder) => {
    const root = NodePath.join(dir, folder);
    return isFile(NodePath.join(root, "Rubato.exe")) && RUBATO_ONLY_FILES.some((file) => isFile(NodePath.join(root, ...file.split("/"))));
  });
}

/** The newest change time of a work folder and the app folders in it: what "older than an hour" is measured on. */
async function newestChange(dir: string, stat: NodeFS.Stats): Promise<number> {
  let newest = stat.mtimeMs;
  for (const folder of NSIS_APP_FOLDERS) {
    try { newest = Math.max(newest, (await NodeFSP.stat(NodePath.join(dir, folder))).mtimeMs); } catch { /* absent */ }
  }
  return newest;
}

export async function cleanupRubatoUpdateLeftovers(options: CleanupOptions): Promise<CleanupReport> {
  const now = options.now ?? Date.now;
  const isAlive = options.isAlive ?? isProcessAlive;
  const platform = options.platform ?? process.platform;
  const removeTree = treeRemover(platform, options.removal);
  const report: CleanupReport = { removed: [], kept: [], failed: [] };
  const remove = async (path: string) => {
    try { await removeTree(path); report.removed.push(path); } catch (error) { report.failed.push({ path, error: String(error) }); }
  };
  /** Rename first: Windows refuses it while a file inside is open, and a renamed folder never looks like a runtime. */
  const retire = async (path: string, trashDir: string) => {
    const trash = NodePath.join(trashDir, `.trash-${NodePath.basename(path).replace(/^\.+/, "")}-${now()}`);
    try { await NodeFSP.rename(path, trash); } catch (error) {
      report.kept.push({ path, reason: `in use (${(error as NodeJS.ErrnoException).code ?? String(error)})` });
      return;
    }
    try { await removeTree(trash); report.removed.push(path); } catch (error) { report.failed.push({ path: trash, error: String(error) }); }
  };

  // 1. The unpacked runtimes.
  const base = runtimeBaseDir(options.env, options.home ?? NodeOS.homedir());
  for (const name of await list(base)) {
    const path = NodePath.join(base, name);
    if (/^[0-9a-f]{12}$/i.test(name)) {
      if (!(await realDirectory(path))) continue;
      if (options.activeDir === null) { report.kept.push({ path, reason: "active runtime unknown" }); continue; }
      if (samePath(path, options.activeDir, platform)) continue;
      await retire(path, base);
      continue;
    }
    const staging = /^\.staging-[0-9a-f]{12}-(\d+)$/i.exec(name);
    const lock = /^\.extract-[0-9a-f]{12}\.lock$/i.test(name);
    if (staging || lock) {
      let stat: NodeFS.Stats;
      try { stat = await NodeFSP.lstat(path); } catch { continue; }
      let pid: number | null = staging ? Number(staging[1]) : null;
      if (lock) {
        try { pid = Number((JSON.parse(await NodeFSP.readFile(path, "utf8")) as { pid?: unknown }).pid) || null; } catch { pid = null; }
      }
      const old = now() - stat.mtimeMs > STALE_LOCK_MS;
      if (pid !== null && isAlive(pid)) { report.kept.push({ path, reason: `unpack running in pid ${pid}` }); continue; }
      if (!old && pid === null) { report.kept.push({ path, reason: "recent" }); continue; }
      await remove(path);
      continue;
    }
    if (name.startsWith(".trash-")) await remove(path);
  }

  // Only retire complete, unreferenced generations. Treat an unreadable pin
  // or receipt as an unknown reference, not an invitation to delete packs.
  // Rename under the publisher's lock, do the slow post-order removal outside it.
  const store = packStore(base);
  if (options.activeDir && await realDirectory(base) && await realDirectory(store)) {
    const trash: string[] = [];
    await withPackLock(base, async () => {
      const generation = /^v2-[a-f0-9]{12}$/;
      const pack = /^(?:deps|engine-deps|assets)-[a-f0-9]{12}$/;
      const live = new Set<string>([NodePath.basename(options.activeDir!)]);
      const refs = new Set<string>();
      const names = await NodeFSP.readdir(base);
      const pin = (name: string) => {
        if (!generation.test(name)) throw new Error("Invalid generation pin");
        live.add(name);
      };
      for (const name of names) {
        const path = NodePath.join(base, name);
        const lease = /^\.v2-lease-(\d+)$/.exec(name);
        if (lease && !isAlive(Number(lease[1]))) { await NodeFSP.unlink(path); continue; }
        if (lease || name === ".v2-pending") pin(await NodeFSP.readFile(path, "utf8"));
        if (name === ".v2-history") {
          const history: string[] = JSON.parse(await NodeFSP.readFile(path, "utf8"));
          history.forEach(pin);
        }
      }
      // A fast-patch pointer can only *protect* a local generation. Never use
      // its paths as deletion candidates, even after a failed activation.
      const state = await NodeFSP.readFile(NodePath.join(base, "../fast-patch/fast-patch-state.json"), "utf8")
        .catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; return null; });
      if (state !== null) {
        const slots = JSON.parse(state);
        for (const slot of [slots.current, slots.previous, slots.pending]) if (slot) pin(NodePath.basename(slot.bundleDir));
      }
      const retireV2 = async (path: string) => {
        const to = NodePath.join(NodePath.dirname(path), `.retired-${NodeCrypto.randomUUID()}`);
        try { await NodeFSP.rename(path, to); trash.push(to); return true; }
        catch { report.kept.push({ path, reason: "in use" }); return false; }
      };
      for (const name of names) {
        const path = NodePath.join(base, name);
        if (/^\.retired-[a-f0-9-]{36}$|^\.prepare-v2-[a-f0-9]{12}-[a-z0-9]{6}$/i.test(name)) trash.push(path);
        if (!generation.test(name)) continue;
        if (!(await realDirectory(path))) throw new Error("Redirected generation");
        const ready = JSON.parse(await NodeFSP.readFile(NodePath.join(path, READY_MARKER), "utf8"));
        const manifest = checkedPacks(ready.manifest);
        if (generationName(manifest) !== name || ready.sha256 !== manifest.sha256 || typeof ready.mounted !== "boolean") {
          throw new Error("Invalid generation receipt");
        }
        if (!live.has(name) && await retireV2(path)) continue;
        if (ready.mounted) for (const p of manifest.packs) refs.add(packName(p));
      }
      for (const name of await NodeFSP.readdir(store)) {
        const dir = NodePath.join(store, name);
        if (/^\.retired-[a-f0-9-]{36}$|^\.prepare-[a-z0-9]{6}$/i.test(name)) trash.push(dir);
        if (!pack.test(name) || refs.has(name) || !(await realDirectory(dir))) continue;
        const receipt = JSON.parse(await NodeFSP.readFile(NodePath.join(dir, PACK_RECEIPT), "utf8"));
        if (receipt.schema === 2 && /^[a-f0-9]{64}$/.test(receipt.sha256) && packName(receipt) === name) await retireV2(dir);
      }
    }, false).catch(error => report.failed.push({ path: store, error: String(error) }));
    for (const path of trash) await remove(path);
  }

  // 2. The old runtime folder the installer moved aside, next to the install folder.
  const installParent = NodePath.dirname(options.installDir);
  for (const name of await list(installParent)) {
    if (!name.startsWith(OLD_BUNDLE_PREFIX)) continue;
    const path = NodePath.join(installParent, name);
    if (await realDirectory(path)) await remove(path);
  }

  // 3. NSIS work folders of interrupted Rubato installs.
  const tempDir = options.tempDir ?? NodeOS.tmpdir();
  for (const name of await list(tempDir)) {
    if (!NSIS_TEMP_NAME.test(name)) continue;
    const path = NodePath.join(tempDir, name);
    const stat = await realDirectory(path);
    if (!stat) continue;
    if (!isRubatoNsisTemp(path)) continue;
    if (now() - (await newestChange(path, stat)) < NSIS_TEMP_MIN_AGE_MS) { report.kept.push({ path, reason: "younger than an hour" }); continue; }
    await remove(path);
  }
  // 4. Superseded WSL runtime downloads.
  // An update inside the WSL cache's 24-hour grace period leaves the previous download
  // in place. Once the distro is ready there may never be another archive download to prune it.
  const cache = wslCacheDir(options.env, options.home);
  if (await realDirectory(cache)) {
    const sidecar = NodePath.join(options.installDir, "resources", WSL_ARCHIVE_FILENAME + ".sha256");
    const digest = (await NodeFSP.readFile(sidecar, "utf8").catch(() => "")).trim().toLowerCase();
    if (/^[0-9a-f]{64}$/.test(digest)) {
      const currentName = `wsl-runtime-${digest.slice(0, 16)}.tar.gz`;
      const current = await NodeFSP.lstat(NodePath.join(cache, currentName)).catch(() => null);
      if (current?.isFile()) {
        for (const name of await list(cache)) {
          if (name === currentName || !/^wsl-runtime-[0-9a-f]{16}\.tar\.gz$/.test(name)) continue;
          const path = NodePath.join(cache, name);
          const stat = await NodeFSP.lstat(path).catch(() => null);
          // Never retire a newer install's archive on rollback, or a partial download.
          if (!stat?.isFile() || stat.mtimeMs >= current.mtimeMs || now() - stat.mtimeMs <= 24 * 60 * 60_000) continue;
          try { await NodeFSP.unlink(path); report.removed.push(path); }
          catch (error) { report.failed.push({ path, error: String(error) }); }
        }
      }
    }
  }

  return report;
}

/**
 * Packaged Windows app, after boot: runs the cleanup once `delayMs` later, in the background. Its
 * outcome only reaches the log.
 */
export function scheduleRubatoUpdateCleanup(options: {
  readonly activeDir: string | null;
  readonly delayMs?: number;
  readonly platform?: NodeJS.Platform;
  readonly log?: (line: string) => void;
}): boolean {
  if ((options.platform ?? process.platform) !== "win32") return false;
  const log = options.log ?? ((line: string) => console.log(`${new Date().toISOString()} ${line}`));
  const timer = setTimeout(() => {
    const started = performance.now();
    void cleanupRubatoUpdateLeftovers({
      env: process.env, activeDir: options.activeDir, installDir: NodePath.dirname(process.execPath),
    }).then((report) => {
      log(JSON.stringify({ event: "rubato.update", phase: "cleanup", ms: Math.round(performance.now() - started), removed: report.removed.length, failed: report.failed.length }));
      if (report.removed.length || report.failed.length) {
        log(`rubato cleanup: removed ${report.removed.length} (${report.removed.join(", ")}); failed ${report.failed.length}${
          report.failed.length ? ` (${report.failed.map((entry) => `${entry.path}: ${entry.error}`).join("; ")})` : ""}`);
      }
    }, (error: unknown) => log(`rubato cleanup: ${String(error)}`));
  }, options.delayMs ?? 3 * 60_000);
  timer.unref?.();
  return true;
}
