// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off globalConsole:off extendsNativeError:off -- A plain Electron-side helper, outside the Effect runtime.
// Windows v2 installs four independent archives. An app slot in rt/v2-<hash>
// mounts verified immutable trees in the sibling packs/ store. Older installers
// still supply one archive extracted to rt/<hash> using the v1 donor path.
// Publication by rename keeps partially written generations invisible.
// The archive format is packaging's (harness/rubato-pi/src/bundle-archive.mjs): a POSIX/PAX tar
// compressed with zstd, entries relative to the bundle root. This reader lives in the Electron main
// bundle because that module is inside the archive it reads.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { setImmediate as yieldToLoop } from "node:timers/promises";
import * as NodeZlib from "node:zlib";

export const BUNDLE_DIR_ENV = "RUBATO_BUNDLE_DIR";
export const ARCHIVE_MANIFEST = "rubato-bundle.json";
export const READY_MARKER = ".rubato-bundle-ready.json";
export const FILE_INDEX = ".rubato-bundle-files.json";
export const BUNDLE_MANIFEST = "bundle.json";
/** Bound a wait without ever stealing a slow, live extractor’s lock. */
export const STALE_LOCK_MS = 10 * 60_000;

export interface FileDigestMeta {
  readonly size: number;
  readonly mtimeMs?: number;
  readonly ctimeMs?: number;
  readonly birthtimeMs?: number;
  // NTFS file references are 64-bit. JSON numbers cannot represent every ID.
  readonly dev?: string;
  readonly ino?: string;
  readonly nlink?: number;
  readonly sha256: string;
}

interface SingleArchiveManifest {
  readonly schema: 1;
  /** The archive's file name beside the manifest in `resources`. */
  readonly archive: string;
  readonly version: string;
  readonly commit: string;
  /** Lowercase hex SHA-256 of the archive file as shipped. */
  readonly sha256: string;
  /** Regular files in the archive, when packaging recorded it (progress only). */
  readonly fileCount: number | null;
  readonly stageSha256?: string;
  /** Bytes of those files unpacked, when packaging recorded it (progress and disk-space message). */
  readonly unpackedBytes: number | null;
  /** Optional SHA-256 index for files > 1 MiB so incremental updates can hardlink them without writing. */
  readonly largeFiles?: Readonly<Record<string, FileDigestMeta>>;
}

// Electron cannot import the runtime archive code before it is extracted.
// Keep this allowlist and the generation tuple in sync with bundle-archive.mjs.
export const WINDOWS_PACK_MOUNTS = {
  deps: ["node_modules", "harness/pi-server/node_modules", "harness/companion/call-agent/node_modules",
    "packages/rubato-config-core/node_modules", "harness/companion/call-agent/vendor"],
  "engine-deps": ["engine/pi/node_modules"],
  assets: ["harness/skills", "harness/prompts"],
  app: [],
} as const;
type PackKind = keyof typeof WINDOWS_PACK_MOUNTS;
export interface WindowsPack {
  readonly kind: PackKind;
  readonly file: string;
  readonly sha256: string;
  readonly archiveBytes: number;
  readonly fileCount: number;
  readonly unpackedBytes: number;
  readonly mountPoints: readonly string[];
}
export interface WindowsBundleV2 {
  readonly schema: 2;
  readonly platform: "win32";
  readonly arch: "x64";
  readonly nodeAbi: string;
  readonly version: string;
  readonly commit: string;
  readonly sha256: string;
  readonly stageSha256: string;
  readonly archiveBytes: number;
  readonly fileCount: number;
  readonly unpackedBytes: number;
  readonly packs: readonly WindowsPack[];
}
export type ArchivedBundleManifest = SingleArchiveManifest | WindowsBundleV2;

export function generationDigest(m: Omit<WindowsBundleV2, "sha256">): string {
  return NodeCrypto.createHash("sha256").update(JSON.stringify([2, m.platform, m.arch, m.nodeAbi, m.version, m.commit,
    m.stageSha256, m.packs.map(p => [p.kind, p.sha256, p.archiveBytes, p.fileCount, p.unpackedBytes])])).digest("hex");
}

export function checkedPacks(value: unknown): WindowsBundleV2 {
  const m = value as WindowsBundleV2;
  const kinds = Object.keys(WINDOWS_PACK_MOUNTS) as PackKind[];
  const counts = ["archiveBytes", "fileCount", "unpackedBytes"] as const;
  if (m?.schema !== 2 || m.platform !== "win32" || m.arch !== "x64" || !nonEmpty(m.version) || !nonEmpty(m.commit) ||
      !nonEmpty(m.nodeAbi) || !/^\d+$/.test(m.nodeAbi) || !nonEmpty(m.stageSha256) || !/^[0-9a-f]{64}$/.test(m.stageSha256) ||
      !Array.isArray(m.packs) || m.packs.length !== kinds.length || kinds.some((kind, i) => {
        const p = m.packs[i];
        return p?.kind !== kind || p.file !== `rubato-${kind}.tar.zst` || !nonEmpty(p.sha256) || !/^[0-9a-f]{64}$/.test(p.sha256) ||
          JSON.stringify(p.mountPoints) !== JSON.stringify(WINDOWS_PACK_MOUNTS[kind]) || counts.some(key => count(p[key]) === null);
      }) || counts.some(key => count(m[key]) === null || m[key] !== m.packs.reduce((n, p) => n + p[key], 0)) ||
      m.sha256 !== generationDigest(m)) {
    throw new BundleArchiveError("corrupt", "Invalid Windows v2 pack manifest, mount layout or generation digest");
  }
  return m;
}

export const archiveInput = (resourcesPath: string, manifest: ArchivedBundleManifest) =>
  manifest.schema === 2 ? resourcesPath : NodePath.join(resourcesPath, manifest.archive);

export type ArchivedBundlePlan =
  /** No archive: a macOS or legacy build with `resources/rubato`, a pinned RUBATO_BUNDLE_DIR, or a source checkout. */
  | { readonly kind: "none" }
  | { readonly kind: "ready"; readonly manifest: ArchivedBundleManifest; readonly bundleDir: string }
  | {
      readonly kind: "unpack";
      readonly manifest: ArchivedBundleManifest;
      readonly archivePath: string;
      readonly baseDir: string;
      readonly bundleDir: string;
    };

export interface UnpackProgress {
  /** `waiting`: another Rubato process holds the lock. `extracting`: files are being written. `finishing`: checking and moving into place. */
  readonly phase: "waiting" | "extracting" | "finishing";
  readonly files: number;
  readonly totalFiles: number | null;
  readonly bytes: number;
  /** 0..1, or null while it is not known (waiting). */
  readonly fraction: number | null;
}

const nonEmpty = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const count = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;

/** `%LOCALAPPDATA%\Rubato\rt` (or `~/AppData/Local/Rubato/rt` when LOCALAPPDATA is unset). */
export function runtimeBaseDir(env: NodeJS.ProcessEnv, home: string = NodeOS.homedir()): string {
  const local = nonEmpty(env.LOCALAPPDATA) ? env.LOCALAPPDATA : NodePath.join(home, "AppData", "Local");
  return NodePath.join(local, "Rubato", "rt");
}

export const shortHash = (sha256: string): string => sha256.slice(0, 12).toLowerCase();

/** `resources/rubato-bundle.json`, checked; null when the build has no archive. Throws when it is there but unusable. */
export function readArchivedBundleManifest(resourcesPath: string): ArchivedBundleManifest | null {
  const file = NodePath.join(resourcesPath, ARCHIVE_MANIFEST);
  let text: string;
  try { text = NodeFS.readFileSync(file, "utf8"); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  let value: Record<string, unknown>;
  try { value = JSON.parse(text) as Record<string, unknown>; } catch (error) {
    throw new BundleArchiveError("corrupt", `${file} is not JSON: ${(error as Error).message}`);
  }
  if (value.schema === 2) return checkedPacks(value);
  const archive = value.archive;
  if (value.schema !== 1) throw new BundleArchiveError("corrupt", `${file} has schema ${String(value.schema)}, expected 1`);
  if (!nonEmpty(archive) || archive !== NodePath.basename(archive) || /[\\/:]|^\.\.?$/.test(archive)) {
    throw new BundleArchiveError("corrupt", `${file} names no archive file`);
  }
  if (typeof value.sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(value.sha256)) {
    throw new BundleArchiveError("corrupt", `${file} has no SHA-256`);
  }
  for (const key of ["version", "commit"]) {
    if (!nonEmpty(value[key])) throw new BundleArchiveError("corrupt", `${file} has no ${key}`);
  }
  if (value.stageSha256 !== undefined && (typeof value.stageSha256 !== "string" || !/^[0-9a-f]{64}$/i.test(value.stageSha256))) {
    throw new BundleArchiveError("corrupt", `${file} has an invalid stage digest`);
  }
  let largeFiles: Record<string, FileDigestMeta> | undefined;
  if (value.largeFiles && typeof value.largeFiles === "object" && !Array.isArray(value.largeFiles)) {
    const parsed: Record<string, FileDigestMeta> = {};
    for (const [rel, meta] of Object.entries(value.largeFiles as Record<string, unknown>)) {
      const entry = meta as { size?: unknown; sha256?: unknown } | null;
      if (entry && typeof entry.size === "number" && Number.isSafeInteger(entry.size) && entry.size >= 0
        && typeof entry.sha256 === "string" && /^[0-9a-f]{64}$/i.test(entry.sha256)) {
        parsed[rel] = { size: entry.size, sha256: entry.sha256.toLowerCase() };
      }
    }
    if (Object.keys(parsed).length > 0) largeFiles = parsed;
  }
  return {
    schema: 1, archive, version: value.version as string, commit: value.commit as string,
    sha256: value.sha256.toLowerCase(), fileCount: count(value.fileCount), unpackedBytes: count(value.unpackedBytes),
    ...(value.stageSha256 ? { stageSha256: value.stageSha256.toLowerCase() } : {}),
    ...(largeFiles ? { largeFiles } : {}),
  };
}

/** Whether `dir` holds a finished unpack of the archive with this SHA-256. */
export function isReadyBundleDir(dir: string, sha256: string): boolean {
  try {
    const marker = JSON.parse(NodeFS.readFileSync(NodePath.join(dir, READY_MARKER), "utf8")) as { sha256?: unknown };
    return typeof marker.sha256 === "string" && marker.sha256.toLowerCase() === sha256.toLowerCase()
      && NodeFS.existsSync(NodePath.join(dir, BUNDLE_MANIFEST));
  } catch { return false; }
}

/** What this launch has to do before the runtime can be resolved. Reads a few small files; never unpacks. */
export function planArchivedBundle(options: {
  readonly env: NodeJS.ProcessEnv;
  readonly resourcesPath: string | undefined;
  readonly home?: string;
}): ArchivedBundlePlan {
  const { env, resourcesPath } = options;
  if (nonEmpty(env[BUNDLE_DIR_ENV]) || !nonEmpty(resourcesPath)) return { kind: "none" };
  if (NodeFS.existsSync(NodePath.join(resourcesPath, "rubato", BUNDLE_MANIFEST))) return { kind: "none" };
  const manifest = readArchivedBundleManifest(resourcesPath);
  if (!manifest) return { kind: "none" };
  const baseDir = runtimeBaseDir(env, options.home);
  const bundleDir = NodePath.join(baseDir, manifest.schema === 2 ? generationName(manifest) : shortHash(manifest.sha256));
  if (isReadyBundleDir(bundleDir, manifest.sha256)) return { kind: "ready", manifest, bundleDir };
  return { kind: "unpack", manifest, archivePath: archiveInput(resourcesPath, manifest), baseDir, bundleDir };
}


export type BundleArchiveErrorKind = "corrupt" | "disk-full" | "access" | "other";

export class BundleArchiveError extends Error {
  readonly kind: BundleArchiveErrorKind;
  constructor(kind: BundleArchiveErrorKind, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "BundleArchiveError";
    this.kind = kind;
  }
}

/** Which message the person sees for a failed unpack. */
export function classifyUnpackError(error: unknown): BundleArchiveErrorKind {
  if (error instanceof BundleArchiveError) return error.kind;
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === "ENOSPC" || code === "EDQUOT") return "disk-full";
  if (code === "EPERM" || code === "EACCES" || code === "EBUSY" || code === "EROFS") return "access";
  // node:zlib reports zstd's own names (ZSTD_error_corruption_detected, ZSTD_error_srcSize_wrong, ...).
  if (typeof code === "string" && code.startsWith("ZSTD_error_") && code !== "ZSTD_error_memory_allocation") return "corrupt";
  if (code === "Z_DATA_ERROR" || code === "Z_BUF_ERROR") return "corrupt";
  return "other";
}


export const isProcessAlive = (pid: number): boolean => {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

const delay = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

const TRANSIENT = new Set(["EBUSY", "EPERM", "EACCES", "ENOTEMPTY", "EMFILE", "ENFILE"]);

async function retryRemoval<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try { return await operation(); }
    catch (error) {
      if (attempt > 6 || !TRANSIENT.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
      await delay(200 * attempt);
    }
  }
}

export interface RemovalBudget {
  readonly now?: () => number;
  readonly batchSize?: number;
  readonly paceMs?: number;
  readonly pause?: (ms: number) => Promise<void>;
  readonly cores?: number;
  readonly memory?: number;
}

export function removalBudget(cores = NodeOS.availableParallelism(), memory = NodeOS.totalmem()) {
  const low = cores <= 4 || memory <= 8 * 1024 ** 3;
  return { batchSize: low ? 32 : 128, paceMs: low ? 25 : 10, sliceLimitMs: low ? 10 : 16 };
}

/** Windows fs.rm recursively queues every sibling. Walk post-order with one
 * outstanding operation instead, sharing the budget across retired trees. */
export function treeRemover(platform = process.platform, budget: RemovalBudget = {}) {
  if (platform !== "win32") return (target: string) =>
    NodeFSP.rm(target, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
  const defaults = removalBudget(budget.cores, budget.memory);
  const {
    batchSize = defaults.batchSize,
    paceMs = defaults.paceMs,
    pause = delay,
    now = () => performance.now(),
  } = budget;
  const sliceLimitMs = defaults.sliceLimitMs;
  let count = 0, sliceStart = now();
  async function visit(at: string, entry?: NodeFS.Dirent): Promise<void> {
    // Explicit batches are deterministic. Otherwise bound both the number
    // of operations on fast disks and elapsed work on slow disks.
    if (paceMs && (count >= batchSize || (budget.batchSize === undefined && now() - sliceStart >= sliceLimitMs))) {
      await pause(paceMs);
      count = 0;
      sliceStart = now();
    }
    count++;
    try {
      // A directory may have become a junction while the traversal was paused.
      const item = entry && (entry.isFile() || entry.isSymbolicLink()) ? entry : await retryRemoval(() => NodeFSP.lstat(at));
      const directory = item.isDirectory() && !item.isSymbolicLink();
      if (directory) {
        const children = await retryRemoval(() => NodeFSP.readdir(at, { withFileTypes: true }));
        for (const child of children) await visit(NodePath.join(at, child.name), child);
      }
      await retryRemoval(() => directory ? NodeFSP.rmdir(at) : NodeFSP.unlink(at));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return visit;
}

export async function removeTree(target: string): Promise<void> {
  await treeRemover()(target);
}

/** A rename that waits out short-lived Windows locks (antivirus scanning fresh files). */
async function renameWithRetry(from: string, to: string, attempts = 41): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try { await NodeFSP.rename(from, to); return; } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (attempt >= attempts || !TRANSIENT.has(code)) throw error;
      await delay(Math.min(2_000, 100 * attempt));
    }
  }
}


interface LockOwner { readonly pid: number; readonly startedAt: number }

async function readLock(file: string): Promise<{ owner: LockOwner | null; mtimeMs: number } | null> {
  let stat: NodeFS.Stats;
  try { stat = await NodeFSP.stat(file); } catch { return null; }
  try {
    const value = JSON.parse(await NodeFSP.readFile(file, "utf8")) as Partial<LockOwner>;
    const pid = count(value.pid);
    const startedAt = typeof value.startedAt === "number" ? value.startedAt : stat.mtimeMs;
    return { owner: pid === null ? null : { pid, startedAt }, mtimeMs: stat.mtimeMs };
  } catch { return { owner: null, mtimeMs: stat.mtimeMs }; }
}

export interface LockDeps {
  readonly pid: number;
  readonly now: () => number;
  readonly isAlive: (pid: number) => boolean;
}

/** Elapsed time alone says nothing about a live owner on slow disks. */
export function lockIsStale(lock: { owner: LockOwner | null; mtimeMs: number }, deps: LockDeps): boolean {
  // Unreadable: another process may be writing it this instant. Give it a few seconds.
  if (!lock.owner) return deps.now() - lock.mtimeMs > 5_000;
  return !deps.isAlive(lock.owner.pid);
}

async function tryTakeLock(file: string, deps: LockDeps): Promise<boolean> {
  try {
    const handle = await NodeFSP.open(file, "wx");
    try { await handle.writeFile(`${JSON.stringify({ pid: deps.pid, startedAt: deps.now() })}\n`); } finally { await handle.close(); }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

async function releaseLock(file: string, pid: number): Promise<void> {
  const lock = await readLock(file);
  if (lock?.owner?.pid === pid) await NodeFSP.rm(file, { force: true }).catch(() => {});
}


const BLOCK = 512;

function parseOctal(field: Buffer): number {
  // Base-256 for sizes over 8 GiB (GNU/star); never needed here but cheap to read.
  if ((field[0] ?? 0) & 0x80) {
    let value = (field[0] ?? 0) & 0x7f;
    for (let i = 1; i < field.length; i += 1) value = value * 256 + (field[i] ?? 0);
    return value;
  }
  const text = field.toString("latin1").replace(/\0.*$/s, "").trim();
  if (text === "") return 0;
  if (!/^[0-7]+$/.test(text)) throw new BundleArchiveError("corrupt", `bad tar number "${text}"`);
  return Number.parseInt(text, 8);
}

const cString = (field: Buffer): string => {
  const end = field.indexOf(0);
  return field.subarray(0, end === -1 ? field.length : end).toString("utf8");
};

function headerChecksumOk(block: Buffer): boolean {
  const stored = parseOctal(block.subarray(148, 156));
  let sum = 0;
  for (let i = 0; i < BLOCK; i += 1) sum += i >= 148 && i < 156 ? 0x20 : (block[i] ?? 0);
  return sum === stored;
}

/** PAX extended header records: `<len> <key>=<value>\n`. */
export function parsePaxRecords(data: Buffer): Map<string, string> {
  const records = new Map<string, string>();
  let at = 0;
  while (at < data.length) {
    const space = data.indexOf(0x20, at);
    if (space === -1) break;
    const length = Number.parseInt(data.subarray(at, space).toString("latin1"), 10);
    if (!Number.isSafeInteger(length) || length <= 0 || at + length > data.length) {
      throw new BundleArchiveError("corrupt", "bad PAX record");
    }
    const record = data.subarray(space + 1, at + length - 1).toString("utf8");
    const eq = record.indexOf("=");
    if (eq > 0) records.set(record.slice(0, eq), record.slice(eq + 1));
    at += length;
  }
  return records;
}

/**
 * The relative path an entry may be written to, or an error. Rejects absolute paths, drive letters,
 * `..`, backslashes (a separator on Windows), colons (NTFS streams) and NUL.
 */
export function safeEntryPath(name: string): string {
  let path = name;
  while (path.startsWith("./")) path = path.slice(2);
  path = path.replace(/\/+$/, "");
  if (path === "" || path === ".") return "";
  if (/[\0\\:]/.test(path) || path.startsWith("/") || /^[A-Za-z]:/.test(path)) {
    throw new BundleArchiveError("corrupt", `unsafe path in archive: ${JSON.stringify(name)}`);
  }
  const parts = path.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    throw new BundleArchiveError("corrupt", `unsafe path in archive: ${JSON.stringify(name)}`);
  }
  return parts.join("/");
}

const inside = (root: string, target: string): boolean => {
  const rel = NodePath.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !NodePath.isAbsolute(rel));
};

export function unpackBudget(platform: NodeJS.Platform = process.platform, env = process.env,
  cores = NodeOS.availableParallelism(), memory = NodeOS.totalmem()) {
  const ultraLow = memory <= 4 * 1024 ** 3 || (cores <= 2 && memory <= 8 * 1024 ** 3);
  const low = cores <= 4 || memory <= 8 * 1024 ** 3;
  const windows = platform === "win32";
  const setting = (value: string | undefined, min: number, max: number, fallback: number) =>
    value && /^\d+$/.test(value) && Number(value) >= min && Number(value) <= max ? Number(value) : fallback;
  return {
    concurrency: setting(env.RUBATO_UNPACK_CONCURRENCY, 1, 16, windows ? (ultraLow ? 1 : low ? 2 : 4) : 16),
    paceMs: setting(env.RUBATO_UNPACK_PACE_MS, 0, 1000, windows ? (ultraLow ? 16 : low ? 12 : 2) : 0),
    burst: windows ? (ultraLow ? 8 : low ? 16 : 32) : 32,
    sliceMs: windows ? (ultraLow ? 15 : low ? 20 : 15) : 40,
  };
}

/** Temporarily lowers process priority during heavy Windows archive extraction so OS input stays responsive. */
async function withWindowsBelowNormalPriority<T>(run: () => Promise<T>): Promise<T> {
  if (process.platform !== "win32") return run();
  let previous: number | null = null;
  try {
    previous = NodeOS.getPriority(0);
    const target = NodeOS.constants.priority.PRIORITY_BELOW_NORMAL;
    if (previous < target) NodeOS.setPriority(0, target);
  } catch { previous = null; }
  try {
    return await run();
  } finally {
    if (previous !== null) {
      try { NodeOS.setPriority(0, previous); } catch { /* best effort */ }
    }
  }
}

// Keep in step with validate-stage.mjs. Electron cannot load a validator from the
// runtime it is still extracting. Signing changes native binary hashes after staging.
const STAGE_RECEIPT = "engine/pi/rubato-pi-stage.json";
export async function verifyUnpackedStageIntegrity(bundleDir: string, expectedReceipt?: string, expected?: WindowsBundleV2): Promise<void> {
  const verified = await verifiedGenerationMounts(bundleDir, expected);
  const mountedModules = verified?.mounts["engine/pi/node_modules"];
  const root = NodePath.join(bundleDir, "engine", "pi");
  let text: string;
  try { text = await NodeFSP.readFile(NodePath.join(bundleDir, STAGE_RECEIPT), "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    if (expectedReceipt) throw new Error(`Candidate stage is missing ${STAGE_RECEIPT}`);
    // Minimal bundles have no stage. A receipt that was unpacked and then lost is corruption.
    if (!NodeFS.existsSync(NodePath.join(bundleDir, FILE_INDEX))) return;
    const index = JSON.parse(await NodeFSP.readFile(NodePath.join(bundleDir, FILE_INDEX), "utf8"));
    if (!index.files?.[STAGE_RECEIPT]) return;
    throw new Error(`Candidate stage is missing ${STAGE_RECEIPT}`);
  }
  expectedReceipt ??= verified?.manifest.stageSha256;
  if (expectedReceipt && NodeCrypto.createHash("sha256").update(text).digest("hex") !== expectedReceipt) {
    throw new Error(`Candidate stage payload hash mismatch: ${STAGE_RECEIPT}`);
  }
  type Payload = { path: string; sha256: string };
  const receipt = JSON.parse(text) as {
    packageSha256: string; lockSha256: string;
    deployed?: { schema: number; files: Payload[] };
    files: Array<{ path: string; after: string; patches: string[] }>;
    addedFiles: Payload[]; binShims: Payload[];
  };
  if (!Array.isArray(receipt?.files) || !Array.isArray(receipt.addedFiles) || !Array.isArray(receipt.binShims)) {
    throw new Error("Candidate stage is missing its payload records");
  }
  for (const hook of ["dist/main.js", "dist/main.d.ts", "dist/core/agent-session-services.js", "dist/core/agent-session-services.d.ts"]) {
    const file = receipt.files.find((entry) => entry?.path === `node_modules/@earendil-works/pi-coding-agent/${hook}`);
    if (!file?.patches?.includes(`runtime-factories/${hook}`)) throw new Error(`Candidate stage is missing required factory hook: ${hook}`);
  }
  const canonical = await NodeFSP.realpath(root);
  if (!inside(await NodeFSP.realpath(bundleDir), canonical)) throw new Error("Candidate stage payload escaped runtime: engine/pi");
  const packaged = NodeFS.existsSync(NodePath.join(canonical, "..", "..", BUNDLE_MANIFEST));
  const seen = new Set<string>();
  const deployed = receipt.deployed;
  const generation = await NodeFSP.realpath(bundleDir);
  if (deployed !== undefined && (deployed?.schema !== 2 || !Array.isArray(deployed.files) || !deployed.files.length ||
      (verified && deployed.files.length + 1 !== verified.manifest.fileCount) ||
      NodePath.relative(NodePath.join(generation, STAGE_RECEIPT), await NodeFSP.realpath(NodePath.join(generation, STAGE_RECEIPT))))) {
    throw new Error("Invalid deployed stage seal");
  }
  const entries = deployed?.files ?? [
    { path: "package.json", sha256: receipt.packageSha256 },
    { path: "package-lock.json", sha256: receipt.lockSha256 },
    ...receipt.files.map((file) => ({ path: file?.path, sha256: file?.after })),
    ...receipt.addedFiles, ...receipt.binShims,
  ];
  const verify = async (entry: Payload) => {
    const path = entry?.path;
    if (typeof path !== "string" || !path || NodePath.isAbsolute(path) || path.split(/[\\/]/).includes("..") ||
        seen.has(path) || !/^[a-f0-9]{64}$/.test(entry.sha256)) {
      throw new Error(`Invalid candidate stage payload record: ${String(path)}`);
    }
    seen.add(path);
    if (deployed) {
      if (/[:\\\0]/.test(path) || path.split("/").some(p => !p || p === "." || p === "..")) throw new Error(`Invalid deployed stage path: ${path}`);
      const mount = Object.keys(verified?.mounts ?? {}).find(key => path.startsWith(`${key}/`));
      const target = mount && verified ? NodePath.join(verified.mounts[mount]!, path.slice(mount.length + 1)) : NodePath.join(generation, path);
      const resolved = await NodeFSP.realpath(NodePath.join(generation, path));
      if (NodePath.relative(target, resolved)) throw new Error(`Candidate stage payload escaped runtime: ${path}`);
      let data: Buffer | string = await NodeFSP.readFile(resolved);
      if (path === "engine/pi/rubato-install.json") {
        const install = JSON.parse(data.toString());
        if (install.hashes?.stageReceipt !== NodeCrypto.createHash("sha256").update(text).digest("hex")) throw new Error("Candidate stage install digest mismatch");
        install.hashes.stageReceipt = "";
        data = JSON.stringify(install);
      }
      if (NodeCrypto.createHash("sha256").update(data).digest("hex") !== entry.sha256) throw new Error(`Candidate stage payload hash mismatch: ${path}`);
      return;
    }
    const resolved = await NodeFSP.realpath(NodePath.join(canonical, path));
    const stat = await NodeFSP.stat(resolved);
    const owner = mountedModules && path.startsWith("node_modules/") ? mountedModules : canonical;
    if (!inside(owner, resolved) || !stat.isFile()) throw new Error(`Candidate stage payload escaped runtime: ${path}`);
    if (packaged && /\.(?:node|dylib|dll|exe)$/i.test(path) && stat.size > 0 && !expectedReceipt) return;
    if (NodeCrypto.createHash("sha256").update(await NodeFSP.readFile(resolved)).digest("hex") !== entry.sha256) {
      throw new Error(`Candidate stage payload hash mismatch: ${path}`);
    }
  };
  // Keep the libuv pool busy without opening hundreds of files at once. Drain
  // each batch even on failure before Windows attempts to retire the folder.
  const { concurrency } = unpackBudget();
  for (let i = 0; i < entries.length; i += concurrency) {
    if (i > 0) await yieldToLoop();
    const results = await Promise.allSettled(entries.slice(i, i + concurrency).map(verify));
    for (const result of results) if (result.status === "rejected") throw result.reason;
  }
  if (deployed) {
    for (const key of ["engine/pi/rubato-install.json", "engine/pi/rubato-features/rubato-components/bootstrap.mjs", "bundle.json"]) {
      if (!seen.has(key)) throw new Error(`Missing deployed stage output: ${key}`);
    }
  }
}

function fileIdentity(st: NodeFS.BigIntStats) {
  const ms = (ns: bigint) => Number(ns / 1_000_000n) + Number(ns % 1_000_000n) / 1e6;
  return { dev: String(st.dev), ino: String(st.ino), nlink: Number(st.nlink),
    mtimeMs: ms(st.mtimeNs), ctimeMs: ms(st.ctimeNs), birthtimeMs: ms(st.birthtimeNs) };
}

// Retiring a sibling runtime advances NTFS change time without modifying the
// surviving data. Require a real link-count drop, not just a restored mtime.
export function donorIdentityMatches(meta: FileDigestMeta, st: NodeFS.BigIntStats, platform = process.platform) {
  const current = fileIdentity(st);
  if (!st.isFile() || st.size !== BigInt(meta.size) || st.ino <= 0n || st.dev <= 0n || current.birthtimeMs <= 0 ||
      meta.dev !== current.dev || meta.ino !== current.ino || meta.birthtimeMs !== current.birthtimeMs ||
      meta.mtimeMs !== current.mtimeMs || typeof meta.ctimeMs !== "number" || meta.ctimeMs <= 0) return false;
  return meta.ctimeMs === current.ctimeMs || (platform === "win32" && current.ctimeMs > meta.ctimeMs &&
    typeof meta.nlink === "number" && current.nlink < meta.nlink);
}

async function linkVerifiedDonor(source: string, at: string, meta: FileDigestMeta, stats: ExtractStats): Promise<boolean> {
  try {
    const st = await NodeFSP.lstat(source, { bigint: true });
    if (!st.isFile() || st.size !== BigInt(meta.size)) return false;
    if (!donorIdentityMatches(meta, st)) {
      stats.donorRehashBytes = (stats.donorRehashBytes ?? 0) + meta.size;
      const hash = NodeCrypto.createHash("sha256");
      // Legacy indexes and uncertain identities still require the actual bytes.
      if (meta.size <= 1024 * 1024) hash.update(await NodeFSP.readFile(source));
      else for await (const chunk of NodeFS.createReadStream(source)) hash.update(chunk);
      if (hash.digest("hex") !== meta.sha256) return false;
    }
    await NodeFSP.link(source, at);
    return true;
  } catch { return false; } // Missing, locked or cross-volume: write the archive bytes.
}

export interface ExtractStats { files: number; directories: number; links: number; bytes: number; hardlinked?: number; donorRehashBytes?: number }

export interface DonorRuntime {
  readonly dir: string;
  readonly files: Readonly<Record<string, FileDigestMeta>>;
}

export interface ExtractOptions {
  readonly packKind?: PackKind;
  /** Called with the running totals as entries finish (not throttled). */
  readonly onEntry?: (stats: Readonly<ExtractStats>) => void;
  /** Files at most this big are buffered and written in parallel; larger ones stream. */
  readonly smallFileBytes?: number;
  /** Parallel small-file writes. */
  readonly concurrency?: number;
  readonly budget?: ReturnType<typeof unpackBudget> & {
    readonly now?: () => number;
    readonly pause?: (ms: number) => Promise<void>;
  };
  /** Previous unpacked runtime whose unchanged files may be hardlinked instead of rewritten. */
  readonly donor?: DonorRuntime | null;
  /** Optional SHA-256 index for large files (> smallFileBytes) from rubato-bundle.json. */
  readonly largeFileDigests?: Readonly<Record<string, FileDigestMeta>>;
  /** Called for each extracted regular file with its relative POSIX path, size and lowercase SHA-256. */
  readonly onFileDigest?: (relative: string, meta: FileDigestMeta) => void;
}

/**
 * Writes a decompressed tar stream into `root`, which must exist. Regular files, directories,
 * symlinks and hard links that stay inside `root`; anything else is rejected.
 */
export async function extractTar(source: AsyncIterable<Buffer>, root: string, options: ExtractOptions = {}): Promise<ExtractStats> {
  const smallFileBytes = options.smallFileBytes ?? 1024 * 1024;
  const { paceMs, burst, sliceMs, concurrency: defaultConcurrency } = options.budget ?? unpackBudget();
  const now = options.budget?.now ?? (() => performance.now());
  const pause = options.budget?.pause ?? delay;
  const concurrency = options.concurrency ?? defaultConcurrency;
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new RangeError("Invalid unpack concurrency");
  // Windows can round even a 2 ms timeout up to a whole 15.6 ms tick.
  // Charge only completed writes, never archive reads, links or directories.
  // Concurrent small writes share one cooldown rather than sleeping per file.
  let burstFiles = 0, burstBytes = 0, sliceStart = now();
  let cooldown: Promise<void> | undefined;
  function wrote(bytes: number, files: number) {
    if (!paceMs || cooldown) return cooldown;
    burstFiles += files;
    burstBytes += bytes;
    if ((burstFiles < burst && burstBytes < 2 * 1024 * 1024) || now() - sliceStart < sliceMs) return;
    cooldown = pause(paceMs).then(() => {
      burstFiles = burstBytes = 0;
      sliceStart = now();
      cooldown = undefined;
    });
    return cooldown;
  }
  const posix = process.platform !== "win32";
  const donor = options.donor ?? null;
  const largeFileDigests = options.largeFileDigests;
  const onFileDigest = options.onFileDigest;
  const record = async (relative: string, at: string, size: number, sha256: string) => {
    if (!onFileDigest) return;
    const st = await NodeFSP.stat(at, { bigint: true });
    onFileDigest(relative, { size, sha256, ...fileIdentity(st) });
  };
  const stats: ExtractStats = { files: 0, directories: 0, links: 0, bytes: 0, hardlinked: 0 };
  const made = new Set<string>([root]);
  const pending = new Set<Promise<void>>();
  let failure: unknown = null;
  const deferredLinks: Array<{ kind: "symlink" | "hardlink"; at: string; target: string; linkText: string }> = [];

  const ensureDir = async (dir: string) => {
    if (made.has(dir)) return;
    await NodeFSP.mkdir(dir, { recursive: true });
    for (let at = dir; !made.has(at) && inside(root, at); at = NodePath.dirname(at)) made.add(at);
  };
  const track = (work: Promise<void>) => {
    const settled = work.then(() => { pending.delete(settled); }, (error: unknown) => { pending.delete(settled); failure ??= error; });
    pending.add(settled);
  };
  const drainTo = async (limit: number) => {
    while (pending.size > limit) await Promise.race(pending);
    if (failure) throw failure;
  };
  const entryFinished = (kind: "file" | "dir" | "link", bytes = 0) => {
    if (kind === "file") { stats.files += 1; stats.bytes += bytes; } else if (kind === "dir") stats.directories += 1; else stats.links += 1;
    options.onEntry?.(stats);
  };

  // A pull reader over the stream: whole blocks, or data handed out in pieces.
  const iterator = source[Symbol.asyncIterator]();
  let buffered: Buffer[] = [];
  let bufferedBytes = 0;
  let ended = false;
  const fill = async (bytes: number) => {
    while (bufferedBytes < bytes && !ended) {
      const next = await iterator.next();
      if (next.done) { ended = true; break; }
      const chunk = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value as Uint8Array);
      if (chunk.length) { buffered.push(chunk); bufferedBytes += chunk.length; }
    }
    return bufferedBytes >= bytes;
  };
  const take = (bytes: number): Buffer => {
    const joined = buffered.length === 1 ? buffered[0]! : Buffer.concat(buffered, bufferedBytes);
    const out = joined.subarray(0, bytes);
    const rest = joined.subarray(bytes);
    buffered = rest.length ? [rest] : [];
    bufferedBytes = rest.length;
    return out;
  };
  const readExact = async (bytes: number): Promise<Buffer> => {
    if (!(await fill(bytes))) throw new BundleArchiveError("corrupt", "archive ends in the middle of an entry");
    return Buffer.from(take(bytes));
  };
  /** Hands `bytes` of entry data to `sink` piece by piece, then skips the block padding. */
  const pipeData = async (bytes: number, sink: (piece: Buffer) => Promise<void> | void) => {
    let left = bytes;
    while (left > 0) {
      if (bufferedBytes === 0 && !(await fill(1))) throw new BundleArchiveError("corrupt", "archive ends in the middle of a file");
      const piece = take(Math.min(left, bufferedBytes));
      left -= piece.length;
      await sink(piece);
    }
    const pad = (BLOCK - (bytes % BLOCK)) % BLOCK;
    if (pad) await readExact(pad);
  };

  // Writes still in flight when something fails must finish before the caller removes staging.
  try {
    return await readEntries();
  } catch (error) {
    await Promise.allSettled(pending);
    throw error;
  }

  async function readEntries(): Promise<ExtractStats> {
  let pax = new Map<string, string>();
  let globalPax = new Map<string, string>();
  let gnuLongName: string | null = null;
  let gnuLongLink: string | null = null;
  let entries = 0;

  for (;;) {
    if (!(await fill(BLOCK))) {
      if (bufferedBytes === 0) break; // no end-of-archive blocks; tolerated, the hash already vouches for the bytes
      throw new BundleArchiveError("corrupt", "archive ends inside a header");
    }
    const header = Buffer.from(take(BLOCK));
    if (header.every((byte) => byte === 0)) break;
    if (!headerChecksumOk(header)) throw new BundleArchiveError("corrupt", "tar header checksum mismatch");
    const type = String.fromCharCode(header[156] ?? 0x30);
    const ustar = header.subarray(257, 262).toString("latin1") === "ustar";
    let name = cString(header.subarray(0, 100));
    const prefix = ustar ? cString(header.subarray(345, 500)) : "";
    if (prefix) name = `${prefix}/${name}`;
    let linkName = cString(header.subarray(157, 257));
    let size = parseOctal(header.subarray(124, 136));
    let mode = parseOctal(header.subarray(100, 108)) & 0o7777;

    if (type === "x" || type === "g") {
      const records = parsePaxRecords(await readExact(size).then(async (data) => {
        const pad = (BLOCK - (size % BLOCK)) % BLOCK;
        if (pad) await readExact(pad);
        return data;
      }));
      if (type === "g") globalPax = new Map([...globalPax, ...records]); else pax = records;
      continue;
    }
    if (type === "L" || type === "K") {
      const data = await readExact(size);
      const pad = (BLOCK - (size % BLOCK)) % BLOCK;
      if (pad) await readExact(pad);
      const text = cString(data);
      if (type === "L") gnuLongName = text; else gnuLongLink = text;
      continue;
    }
    const ext = new Map([...globalPax, ...pax]);
    pax = new Map();
    if (gnuLongName !== null) { name = gnuLongName; gnuLongName = null; }
    if (gnuLongLink !== null) { linkName = gnuLongLink; gnuLongLink = null; }
    if (ext.has("path")) name = ext.get("path")!;
    if (ext.has("linkpath")) linkName = ext.get("linkpath")!;
    if (ext.has("size")) {
      const paxSize = Number(ext.get("size"));
      if (!Number.isSafeInteger(paxSize) || paxSize < 0) throw new BundleArchiveError("corrupt", "bad PAX size");
      size = paxSize;
    }
    if (mode === 0) mode = type === "5" ? 0o755 : 0o644;

    if (++entries % 64 === 0) await yieldToLoop();
    const relative = safeEntryPath(name);
    if (options.packKind) {
      const lower = relative.toLowerCase();
      const owner = Object.entries(WINDOWS_PACK_MOUNTS).find(([, paths]) => paths.some(path =>
        lower === path || lower.startsWith(`${path}/`)))?.[0] ?? "app";
      if (type === "1" || type === "2" || owner !== options.packKind || !relative ||
          relative.split("/").some(segment => /[. ]$|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(segment))) {
        throw corrupt(`Invalid entry in ${options.packKind} pack: ${relative}`);
      }
    }
    const at = relative === "" ? root : NodePath.join(root, ...relative.split("/"));
    if (!inside(root, at)) throw new BundleArchiveError("corrupt", `unsafe path in archive: ${JSON.stringify(name)}`);

    if (type === "5") {
      if (size) await pipeData(size, () => {});
      await ensureDir(at);
      entryFinished("dir");
      continue;
    }
    if (relative === "") throw new BundleArchiveError("corrupt", "archive entry without a name");
    if (type === "0" || type === "\0" || type === "7") {
      await ensureDir(NodePath.dirname(at));
      const fileMode = posix ? mode & 0o777 : undefined;
      if (size <= smallFileBytes) {
        // Acquire a slot before buffering: at most concurrency × 1 MiB of
        // retained small-file payloads, including the file being assembled.
        await drainTo(concurrency - 1);
        const pieces: Buffer[] = [];
        await pipeData(size, (piece) => { pieces.push(Buffer.from(piece)); });
        const data = pieces.length === 1 ? pieces[0]! : Buffer.concat(pieces, size);
        const digest = (donor || onFileDigest) ? NodeCrypto.createHash("sha256").update(data).digest("hex") : null;
        const donorMeta = digest ? donor?.files[relative] : undefined;
        const donorPath = donor && donorMeta && donorMeta.size === size && donorMeta.sha256 === digest
          ? NodePath.join(donor.dir, ...relative.split("/"))
          : null;
        track((async () => {
          if (donorPath && donorMeta && await linkVerifiedDonor(donorPath, at, donorMeta, stats)) {
            stats.hardlinked = (stats.hardlinked ?? 0) + 1;
          } else {
            if (cooldown) await cooldown;
            await NodeFSP.writeFile(at, data, fileMode === undefined ? undefined : { mode: fileMode });
            await wrote(size, 1);
          }
          if (digest) await record(relative, at, size, digest);
          entryFinished("file", size);
        })());
      } else {
        const expectedLarge = largeFileDigests?.[relative];
        const donorMeta = donor?.files[relative];
        if (donor && expectedLarge && donorMeta && expectedLarge.size === size && donorMeta.size === size &&
            expectedLarge.sha256 === donorMeta.sha256 &&
            await linkVerifiedDonor(NodePath.join(donor.dir, relative), at, donorMeta, stats)) {
          const fileHash = NodeCrypto.createHash("sha256");
          await pipeData(size, (piece) => { fileHash.update(piece); });
          const actualDigest = fileHash.digest("hex");
          if (actualDigest !== expectedLarge.sha256) {
            throw new BundleArchiveError("corrupt", `large file SHA-256 mismatch for ${relative}`);
          }
          stats.hardlinked = (stats.hardlinked ?? 0) + 1;
          await record(relative, at, size, actualDigest);
          entryFinished("file", size);
        } else {
          const fileHash = onFileDigest ? NodeCrypto.createHash("sha256") : null;
          if (cooldown) await cooldown;
          const handle = await NodeFSP.open(at, "w", fileMode);
          try {
            await pipeData(size, async (piece) => {
              fileHash?.update(piece);
              if (cooldown) await cooldown;
              for (let offset = 0; offset < piece.length;) offset += (await handle.write(piece, offset)).bytesWritten;
              await wrote(piece.length, 0);
            });
          } finally { await handle.close(); }
          await wrote(0, 1);
          if (fileHash) await record(relative, at, size, fileHash.digest("hex"));
          entryFinished("file", size);
        }
      }
      continue;
    }
    if (type === "2" || type === "1") {
      if (size) await pipeData(size, () => {});
      if (!nonEmpty(linkName)) throw new BundleArchiveError("corrupt", `link without a target: ${relative}`);
      // A symlink target is relative to its folder, a hard link's to the archive root; both must stay inside.
      const target = type === "2"
        ? (linkName.startsWith("/") || /^[A-Za-z]:/.test(linkName) || linkName.includes("\\") ? null : NodePath.resolve(NodePath.dirname(at), linkName))
        : NodePath.join(root, ...safeEntryPath(linkName).split("/"));
      if (!target || !inside(root, target)) throw new BundleArchiveError("corrupt", `link escapes the bundle: ${relative} -> ${linkName}`);
      await ensureDir(NodePath.dirname(at));
      deferredLinks.push({ kind: type === "2" ? "symlink" : "hardlink", at, target, linkText: linkName });
      continue;
    }
    throw new BundleArchiveError("corrupt", `unsupported tar entry type "${type}" for ${relative}`);
  }
  // The end-of-archive blocks can come before the last compressed bytes; read the rest so the
  // caller's hash of the archive covers every byte.
  while (!(await iterator.next()).done) { /* trailing padding */ }
  await drainTo(0);
  // Links last, so their targets exist. Windows needs a privilege for symlinks, so there a link
  // becomes a copy of its target; a link to another link waits a pass until that one is there.
  let waiting = deferredLinks;
  while (waiting.length) {
    const next: typeof waiting = [];
    for (const link of waiting) {
      if (link.kind === "symlink") {
        try { await NodeFSP.symlink(link.linkText, link.at); } catch (error) {
          if (posix) throw error;
          if (!NodeFS.existsSync(link.target)) { next.push(link); continue; }
          await NodeFSP.cp(link.target, link.at, { recursive: true, dereference: true });
        }
      } else {
        if (!NodeFS.existsSync(link.target)) { next.push(link); continue; }
        try { await NodeFSP.link(link.target, link.at); } catch { await NodeFSP.copyFile(link.target, link.at); }
      }
      entryFinished("link");
    }
    // A link whose target never appears points nowhere in the bundle either: leave it out.
    if (next.length === waiting.length) throw new BundleArchiveError("corrupt", "unresolved archive links");
    waiting = next;
  }
  return stats;
  }
}


export interface UnpackDeps extends LockDeps {
  /** How often a waiting process looks for the other one's result. */
  readonly pollMs: number;
  /** Minimum time between progress calls while extracting. */
  readonly progressEveryMs: number;
  readonly rename: (from: string, to: string) => Promise<void>;
}

export const defaultUnpackDeps = (): UnpackDeps => ({
  pid: process.pid, now: Date.now, isAlive: isProcessAlive, rename: renameWithRetry, pollMs: 250, progressEveryMs: 80,
});

const lockPath = (baseDir: string, hash: string) => NodePath.join(baseDir, `.extract-${hash}.lock`);
export const stagingPrefix = (hash: string) => `.staging-${hash}-`;

export const PACK_RECEIPT = ".rubato-pack-ready.json";
export const packStore = (base: string) => NodePath.join(NodePath.dirname(base), "packs");
export const packName = (pack: WindowsPack) => `${pack.kind}-${shortHash(pack.sha256)}`;
export const generationName = (m: WindowsBundleV2) => `v2-${shortHash(m.sha256)}`;
const corrupt = (message: string) => new BundleArchiveError("corrupt", message);
const jsonAt = async (file: string) => JSON.parse(await NodeFSP.readFile(file, "utf8"));

// Serialize generation publication and GC, not just extractions of the same build:
// a new build can reuse an older pack just as its last generation is retired.
export async function withPackLock<T>(base: string, run: () => Promise<T>, wait = true): Promise<T | undefined> {
  await NodeFSP.mkdir(base, { recursive: true });
  const file = NodePath.join(base, ".packs.lock");
  const deps = defaultUnpackDeps();
  const start = deps.now();
  while (!(await tryTakeLock(file, deps))) {
    if (!wait) return undefined;
    if (deps.now() - start > STALE_LOCK_MS) throw new BundleArchiveError("access", "Another process holds the pack lock");
    const held = await readLock(file);
    if (held && lockIsStale(held, deps)) {
      await NodeFSP.rm(file, { force: true });
    } else await delay(deps.pollMs);
  }
  try { return await run(); } finally { await releaseLock(file, deps.pid); }
}

async function exactDirectory(dir: string) {
  if (NodePath.relative(dir, await NodeFSP.realpath(dir)) || !(await NodeFSP.lstat(dir)).isDirectory()) {
    throw corrupt(`Unexpected redirected pack path: ${dir}`);
  }
}

function packReceipt(m: WindowsBundleV2, p: WindowsPack) {
  return { schema: 2, kind: p.kind, sha256: p.sha256, platform: m.platform, arch: m.arch, nodeAbi: m.nodeAbi };
}

async function checkPack(dir: string, m: WindowsBundleV2, p: WindowsPack) {
  await exactDirectory(dir);
  if (JSON.stringify(await jsonAt(NodePath.join(dir, PACK_RECEIPT))) !== JSON.stringify(packReceipt(m, p))) {
    throw corrupt(`Uncommitted or incompatible pack ${p.kind}`);
  }
  for (const relative of p.mountPoints) await exactDirectory(NodePath.join(dir, relative));
}

// Never accept absolute targets from local JSON. Reconstruct every target from
// the fixed schema, full generation digest and the sibling store, then compare.
async function verifiedGenerationMounts(bundleDir: string, expected?: WindowsBundleV2) {
  const marker = NodePath.join(bundleDir, READY_MARKER);
  if (!expected && !NodeFS.existsSync(marker)) return;
  const ready = await jsonAt(marker);
  if (!expected && ready.schema !== 2) return;
  const m = checkedPacks(ready.manifest);
  if (ready.sha256 !== m.sha256 || (expected && expected.sha256 !== m.sha256) || typeof ready.mounted !== "boolean") {
    throw corrupt("Generation receipt mismatch");
  }
  const root = await NodeFSP.realpath(bundleDir);
  if ((await NodeFSP.lstat(bundleDir)).isSymbolicLink() || (await NodeFSP.lstat(NodePath.dirname(bundleDir))).isSymbolicLink() ||
      NodePath.basename(NodePath.dirname(root)) !== "rt" ||
      (NodePath.basename(root) !== generationName(m) && !NodePath.basename(root).startsWith(`.prepare-${generationName(m)}-`))) {
    throw corrupt("Invalid generation location");
  }
  const store = packStore(NodePath.dirname(root));
  const mounts: Record<string, string> = {};
  if (ready.mounted) await exactDirectory(store);
  for (const p of m.packs) {
    if (p.kind === "app") continue;
    const dir = NodePath.join(store, packName(p));
    if (ready.mounted) await checkPack(dir, m, p);
    for (const relative of p.mountPoints) {
      const source = NodePath.join(root, relative);
      const target = ready.mounted ? NodePath.join(dir, relative) : source;
      if (NodePath.relative(target, await NodeFSP.realpath(source))) throw corrupt(`Invalid pack mount: ${relative}`);
      if (ready.mounted) mounts[relative] = target;
    }
  }
  if (JSON.stringify(ready.mounts) !== JSON.stringify(mounts)) throw corrupt("Invalid generation mount map");
  return { mounts, manifest: m };
}

/** Fast-channel cache probe. Validate the complete digest and physical roots;
 * app is always part of a generation, never an independent store entry. */
export async function runtimePackReady(directory: string, pack: { kind: string; sha256: string }): Promise<boolean> {
  try {
    if (pack.kind === "app" || !Object.hasOwn(WINDOWS_PACK_MOUNTS, pack.kind) || !/^[a-f0-9]{64}$/.test(pack.sha256) ||
        NodePath.basename(directory) !== `${pack.kind}-${shortHash(pack.sha256)}`) return false;
    const root = await NodeFSP.realpath(NodePath.dirname(directory));
    const dir = NodePath.join(root, NodePath.basename(directory));
    await exactDirectory(dir);
    const receipt = await jsonAt(NodePath.join(dir, PACK_RECEIPT));
    if (receipt.schema !== 2 || receipt.kind !== pack.kind || receipt.sha256 !== pack.sha256 || receipt.platform !== "win32" ||
        receipt.arch !== "x64" || typeof receipt.nodeAbi !== "string" || !/^\d+$/.test(receipt.nodeAbi)) return false;
    for (const point of WINDOWS_PACK_MOUNTS[pack.kind as PackKind]) await exactDirectory(NodePath.join(dir, point));
    return true;
  } catch { return false; }
}

/** Check the slot chosen by a signed manifest, not just its short directory name. */
export async function generationReady(directory: string, sha256: string): Promise<boolean> {
  try {
    const ready = await jsonAt(NodePath.join(directory, READY_MARKER));
    const m = checkedPacks(ready.manifest);
    if (m.sha256 !== sha256 || NodePath.basename(directory) !== generationName(m) ||
        (await NodeFSP.lstat(directory)).isSymbolicLink()) return false;
    await verifyUnpackedStageIntegrity(directory, m.stageSha256, m);
    const bundle = await jsonAt(NodePath.join(directory, BUNDLE_MANIFEST));
    return bundle.version === m.version && bundle.commit === m.commit && bundle.platform === m.platform && bundle.arch === m.arch;
  } catch { return false; }
}

type PackPrepareOptions = {
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
  /** SHA-256 of the exact manifest file covered by the fast-patch signature. */
  readonly expectedSha256?: string;
  readonly log?: (line: string) => void;
  readonly onProgress?: (progress: UnpackProgress) => void;
};

/** Stage without switching process.env or the running engine. The caller owns
 * authentication and activation. An incomplete download cannot become ready. */
export async function prestageRubatoBundleV2(resourcesPath: string, options: PackPrepareOptions = {}): Promise<string> {
  const text = await NodeFSP.readFile(NodePath.join(resourcesPath, ARCHIVE_MANIFEST));
  if (options.expectedSha256 !== undefined && NodeCrypto.createHash("sha256").update(text).digest("hex") !== options.expectedSha256) {
    throw corrupt("Signed runtime manifest digest mismatch");
  }
  const manifest = checkedPacks(JSON.parse(text.toString("utf8")));
  return withWindowsBelowNormalPriority(() =>
    preparePacks(resourcesPath, manifest, runtimeBaseDir(options.env ?? process.env, options.home), options, true),
  );
}

async function preparePacks(resources: string, m: WindowsBundleV2, base: string,
  options: PackPrepareOptions & { readonly forceFresh?: boolean }, pending = false): Promise<string> {
  const started = performance.now();
  const log = options.log ?? console.info;
  const metrics = { hits: [] as string[], writes: [] as string[], files: 0, bytes: 0, archiveBytes: 0,
    mountMs: 0, verifyMs: 0, mounted: false, cached: false };
  const name = generationName(m);
  const target = NodePath.join(base, name);
  await withPackLock(base, async () => {
    const canonicalBase = await NodeFSP.realpath(base);
    if (NodePath.basename(canonicalBase) !== "rt" || (await NodeFSP.lstat(base)).isSymbolicLink()) throw corrupt("Invalid runtime root");
    const store = packStore(canonicalBase);
    const verify = async (dir: string) => {
      const t = performance.now();
      await verifyUnpackedStageIntegrity(dir, m.stageSha256, m);
      const bundle = await jsonAt(NodePath.join(dir, BUNDLE_MANIFEST));
      if (bundle.version !== m.version || bundle.commit !== m.commit || bundle.platform !== m.platform || bundle.arch !== m.arch) {
        throw corrupt("Bundle identity mismatch");
      }
      metrics.verifyMs += Math.round(performance.now() - t);
    };
    async function pin() {
      const pointer = NodePath.join(base, pending ? ".v2-pending" : `.v2-lease-${process.pid}`);
      const tmp = `${pointer}-${NodeCrypto.randomUUID()}`;
      await NodeFSP.writeFile(tmp, name, { flag: "wx" });
      await renameWithRetry(tmp, pointer);
      if (!pending) {
        const history = NodePath.join(base, ".v2-history");
        const prior = await jsonAt(history).catch(() => []);
        const previous = Array.isArray(prior) ? prior.find(value => typeof value === "string" && /^v2-[a-f0-9]{12}$/.test(value) && value !== name) : undefined;
        await NodeFSP.writeFile(tmp, JSON.stringify(previous ? [name, previous] : [name]), { flag: "wx" });
        await renameWithRetry(tmp, history);
      }
    }
    if (!options.forceFresh && isReadyBundleDir(target, m.sha256)) {
      await verify(target);
      await pin();
      metrics.cached = true;
      metrics.mounted = (await jsonAt(NodePath.join(target, READY_MARKER))).mounted;
      return;
    }
    await NodeFSP.mkdir(store, { recursive: true });
    await exactDirectory(store);
    const stage = await NodeFSP.mkdtemp(NodePath.join(canonicalBase, `.prepare-${name}-`));
    let progressAt = 0;
    const extract = async (p: WindowsPack, dir: string) => {
      const archive = NodePath.join(resources, p.file);
      const st = await NodeFSP.lstat(archive);
      if (!st.isFile() || st.size !== p.archiveBytes) throw corrupt(`Pack size mismatch: ${p.kind}`);
      const input = NodeFS.createReadStream(archive, { highWaterMark: 1024 * 1024 });
      const hash = NodeCrypto.createHash("sha256");
      const stream = NodeZlib.createZstdDecompress({ chunkSize: 512 * 1024 });
      input.on("data", chunk => hash.update(chunk));
      input.once("error", err => stream.destroy(err));
      try {
        const stats = await extractTar(input.pipe(stream) as AsyncIterable<Buffer>, dir, {
          packKind: p.kind,
          onEntry: current => {
            const now = performance.now();
            if (now - progressAt < 80) return;
            progressAt = now;
            const files = metrics.files + current.files;
            options.onProgress?.({ phase: "extracting", files, bytes: metrics.bytes + current.bytes, totalFiles: m.fileCount,
              fraction: Math.min(0.99, files / Math.max(1, m.fileCount)) });
          },
        });
        if (hash.digest("hex") !== p.sha256 || stats.files !== p.fileCount || stats.bytes !== p.unpackedBytes) {
          throw corrupt(`Pack SHA-256 or size mismatch: ${p.kind}`);
        }
        metrics.writes.push(p.kind);
        metrics.files += stats.files;
        metrics.bytes += stats.bytes;
        metrics.archiveBytes += st.size;
      } finally { input.destroy(); stream.destroy(); }
    };
    try {
      const immutable = m.packs.filter(p => p.kind !== "app");
      const mounts: Record<string, string> = {};
      let mounted = !options.forceFresh;
      if (mounted) for (const p of immutable) {
        const dir = NodePath.join(store, packName(p));
        if (NodeFS.existsSync(dir)) {
          try { await checkPack(dir, m, p); } catch { mounted = false; break; }
          metrics.hits.push(p.kind);
          continue;
        }
        const temp = await NodeFSP.mkdtemp(NodePath.join(store, ".prepare-"));
        try {
          await extract(p, temp);
          for (const rel of p.mountPoints) await NodeFSP.mkdir(NodePath.join(temp, rel), { recursive: true });
          await NodeFSP.writeFile(NodePath.join(temp, PACK_RECEIPT), JSON.stringify(packReceipt(m, p)), { flag: "wx" });
          await renameWithRetry(temp, dir);
        } catch (error) { await removeTree(temp).catch(() => {}); throw error; }
      }
      await extract(m.packs.find(p => p.kind === "app")!, stage);
      const mountStart = performance.now();
      if (mounted) {
        try {
          for (const p of immutable) for (const relative of p.mountPoints) {
            const from = NodePath.join(store, packName(p), relative);
            const at = NodePath.join(stage, relative);
            await NodeFSP.mkdir(NodePath.dirname(at), { recursive: true });
            await NodeFSP.symlink(from, at, process.platform === "win32" ? "junction" : "dir");
            mounts[relative] = from;
          }
        } catch (error) {
          if (!["EPERM", "EACCES", "ENOTSUP", "EOPNOTSUPP", "EINVAL", "ENOSYS", "EXDEV", "UNKNOWN"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
          for (const relative of Object.keys(mounts)) {
            await NodeFSP.unlink(NodePath.join(stage, relative));
            delete mounts[relative];
          }
          mounted = false;
        }
      }
      metrics.mountMs = Math.round(performance.now() - mountStart);
      metrics.mounted = mounted;
      if (!mounted) for (const p of immutable) {
        await extract(p, stage);
        for (const rel of p.mountPoints) await NodeFSP.mkdir(NodePath.join(stage, rel), { recursive: true });
      }
      options.onProgress?.({ phase: "finishing", files: m.fileCount, totalFiles: m.fileCount, bytes: m.unpackedBytes, fraction: 1 });
      const ready = { schema: 2, sha256: m.sha256, version: m.version, commit: m.commit, manifest: m, mounted, mounts,
        files: m.fileCount, bytes: m.unpackedBytes, hardlinked: 0, unpackedAt: new Date().toISOString() };
      await NodeFSP.writeFile(NodePath.join(stage, READY_MARKER), JSON.stringify(ready), { flag: "wx" });
      await verify(stage);
      const trash = NodePath.join(base, `.retired-${NodeCrypto.randomUUID()}`);
      const replace = NodeFS.existsSync(target);
      if (replace) await renameWithRetry(target, trash);
      try { await renameWithRetry(stage, target); }
      catch (error) {
        if (replace) await renameWithRetry(trash, target);
        throw error;
      }
      await pin();
    } catch (error) { await removeTree(stage).catch(() => {}); throw error; }
  });
  log(JSON.stringify({ event: "rubato.update", phase: "unpack", generation: name, ms: Math.round(performance.now() - started), ...metrics }));
  return target;
}

/** Find the newest already-unpacked ready runtime in `baseDir` that carries a file-digest index. */
export async function findDonorRuntime(baseDir: string, excludeDir: string): Promise<DonorRuntime | null> {
  let names: string[];
  try { names = await NodeFSP.readdir(baseDir); } catch { return null; }
  const candidates: Array<{ dir: string; mtimeMs: number }> = [];
  const excludeNorm = NodePath.resolve(excludeDir).toLowerCase();
  for (const name of names) {
    if (!/^[0-9a-f]{12}$/i.test(name)) continue;
    const dir = NodePath.join(baseDir, name);
    if (NodePath.resolve(dir).toLowerCase() === excludeNorm) continue;
    const readyPath = NodePath.join(dir, READY_MARKER);
    const indexPath = NodePath.join(dir, FILE_INDEX);
    if (!NodeFS.existsSync(readyPath) || !NodeFS.existsSync(indexPath)) continue;
    try {
      const st = await NodeFSP.stat(readyPath);
      candidates.push({ dir, mtimeMs: st.mtimeMs });
    } catch { /* ignore */ }
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const candidate of candidates) {
    try {
      const raw = JSON.parse(await NodeFSP.readFile(NodePath.join(candidate.dir, FILE_INDEX), "utf8")) as {
        schema?: unknown;
        files?: Record<string, FileDigestMeta>;
      };
      if (raw?.schema === 1 && raw.files && typeof raw.files === "object") {
        return { dir: candidate.dir, files: raw.files };
      }
    } catch { /* try older candidate */ }
  }
  return null;
}

async function removeOwnStaleStaging(baseDir: string, hash: string, keep: string): Promise<void> {
  let names: string[] = [];
  try { names = await NodeFSP.readdir(baseDir); } catch { return; }
  for (const name of names) {
    if (!name.startsWith(stagingPrefix(hash))) continue;
    const full = NodePath.join(baseDir, name);
    if (full === keep) continue;
    await removeTree(full).catch(() => {});
  }
}

/**
 * Unpacks the archive into `plan.bundleDir` (see the top of this file) and resolves with it.
 * Safe to run in several processes at once and to interrupt at any point.
 */
export async function unpackArchivedBundle(
  plan: Extract<ArchivedBundlePlan, { kind: "unpack" }>,
  options: {
    readonly onProgress?: (progress: UnpackProgress) => void;
    readonly deps?: Partial<UnpackDeps>;
    readonly log?: (line: string) => void;
    readonly skipDonor?: boolean;
    readonly forceFresh?: boolean;
    readonly retryPublish?: (error: BundleArchiveError) => Promise<boolean>;
  } = {},
): Promise<string> {
  const deps: UnpackDeps = { ...defaultUnpackDeps(), ...options.deps };
  const { manifest, baseDir, bundleDir, archivePath } = plan;
  if (manifest.schema === 2) {
    return withWindowsBelowNormalPriority(() => preparePacks(archivePath, checkedPacks(manifest), baseDir, options));
  }
  const largeFiles = manifest.largeFiles;
  const hash = shortHash(manifest.sha256);
  const lock = lockPath(baseDir, hash);
  const report = options.onProgress ?? (() => {});
  await NodeFSP.mkdir(baseDir, { recursive: true });

  // Take the lock, or wait for whoever holds it.
  let announcedWait = false;
  const waitStarted = deps.now();
  for (;;) {
    if (!options.forceFresh && isReadyBundleDir(bundleDir, manifest.sha256)) return bundleDir;
    if (await tryTakeLock(lock, deps)) break;
    const held = await readLock(lock);
    if (deps.now() - waitStarted > STALE_LOCK_MS) {
      throw new BundleArchiveError("access", "Another process still holds the runtime lock");
    }
    if (held && lockIsStale(held, deps)) {
      // Two processes may both see it stale; only one wins the next `wx` open.
      await NodeFSP.rm(lock, { force: true });
      continue;
    }
    if (!announcedWait) { announcedWait = true; report({ phase: "waiting", files: 0, totalFiles: manifest.fileCount, bytes: 0, fraction: null }); }
    await delay(deps.pollMs);
  }

  const staging = NodePath.join(baseDir, `${stagingPrefix(hash)}${deps.pid}`);
  async function extractAndVerify(donor: DonorRuntime | null): Promise<{
    stats: ExtractStats; fileDigests: Record<string, FileDigestMeta>;
  }> {
    await NodeFSP.mkdir(staging, { recursive: true });

    const archiveSize = (await NodeFSP.stat(archivePath)).size;
    const hasher = NodeCrypto.createHash("sha256");
    let readBytes = 0;
    let lastReport = 0;
    const fraction = (files: number) => {
      const byFiles = manifest.fileCount ? files / manifest.fileCount : null;
      return Math.min(0.99, byFiles ?? (archiveSize ? readBytes / archiveSize : 0));
    };
    report({ phase: "extracting", files: 0, totalFiles: manifest.fileCount, bytes: 0, fraction: 0 });

    const input = NodeFS.createReadStream(archivePath, { highWaterMark: 1024 * 1024 });
    input.on("data", (chunk) => { hasher.update(chunk as Buffer); readBytes += (chunk as Buffer).length; });
    const decompress = NodeZlib.createZstdDecompress({ chunkSize: 512 * 1024 });
    const decompressed = input.pipe(decompress);
    input.once("error", (error) => decompress.destroy(error));
    const fileDigests: Record<string, FileDigestMeta> = {};
    let stats: ExtractStats;
    try {
      stats = await extractTar(decompressed as AsyncIterable<Buffer>, staging, {
        donor,
        ...(largeFiles ? { largeFileDigests: largeFiles } : {}),
        onFileDigest: (rel, meta) => { fileDigests[rel] = meta; },
        onEntry: (current) => {
          const now = deps.now();
          if (now - lastReport < deps.progressEveryMs) return;
          lastReport = now;
          // Packaging counts symlinks as files (bundle-archive.mjs fileCount).
          const files = current.files + current.links;
          report({ phase: "extracting", files, totalFiles: manifest.fileCount, bytes: current.bytes, fraction: fraction(files) });
        },
      });
    } finally {
      input.destroy();
      decompress.destroy();
    }
    if (readBytes < archiveSize) {
      for await (const chunk of NodeFS.createReadStream(archivePath, { start: readBytes })) { hasher.update(chunk as Buffer); }
    }
    report({ phase: "finishing", files: stats.files + stats.links, totalFiles: manifest.fileCount, bytes: stats.bytes, fraction: 1 });
    const digest = hasher.digest("hex");
    if (digest !== manifest.sha256) {
      throw new BundleArchiveError("corrupt", `SHA-256 mismatch (archive ${digest}, expected ${manifest.sha256})`);
    }
    if (manifest.fileCount !== null && stats.files + stats.links !== manifest.fileCount) {
      throw new BundleArchiveError("corrupt", "Archive file count does not match its manifest");
    }
    if (!NodeFS.existsSync(NodePath.join(staging, BUNDLE_MANIFEST))) {
      throw new BundleArchiveError("corrupt", "archive has no bundle.json at its root");
    }
    try { await verifyUnpackedStageIntegrity(staging, manifest.stageSha256); }
    catch (error) {
      if (!donor) throw new BundleArchiveError("corrupt", String(error), { cause: error });
      await removeTree(staging);
      return extractAndVerify(null);
    }
    return { stats, fileDigests };
  }

  try {
    if (!options.forceFresh && isReadyBundleDir(bundleDir, manifest.sha256)) return bundleDir;
    // Leave the current runtime available until its verified replacement can be published.
    await removeOwnStaleStaging(baseDir, hash, "");
    const donor = options.skipDonor || options.forceFresh ? null : await findDonorRuntime(baseDir, bundleDir);
    const { stats, fileDigests } = await withWindowsBelowNormalPriority(() => extractAndVerify(donor));
    await NodeFSP.writeFile(NodePath.join(staging, FILE_INDEX), `${JSON.stringify({ schema: 1, files: fileDigests })}\n`);
    await NodeFSP.writeFile(NodePath.join(staging, READY_MARKER), `${JSON.stringify({
      schema: 1, sha256: manifest.sha256, version: manifest.version, commit: manifest.commit,
      files: stats.files, bytes: stats.bytes, hardlinked: stats.hardlinked ?? 0,
      donorRehashBytes: stats.donorRehashBytes ?? 0, unpackedAt: new Date(deps.now()).toISOString(),
    }, null, 2)}\n`);
    const trash = NodeFS.existsSync(bundleDir) ? NodePath.join(baseDir, `.trash-${hash}-${deps.pid}-${deps.now()}`) : null;
    for (;;) {
      let retired = false;
      try {
        if (trash) { await deps.rename(bundleDir, trash); retired = true; }
        await deps.rename(staging, bundleDir);
        break;
      } catch (error) {
        if (retired && trash && !NodeFS.existsSync(bundleDir)) await deps.rename(trash, bundleDir);
        if (!TRANSIENT.has((error as NodeJS.ErrnoException).code ?? "") || !options.retryPublish) throw error;
        const failure = new BundleArchiveError("access", (error as Error).message, { cause: error });
        if (!(await options.retryPublish(failure))) throw failure;
        // Keep the lock and the completed stage across Try again. Revalidate
        // the receipt after a potentially long wait before publishing it.
        await verifyUnpackedStageIntegrity(staging, manifest.stageSha256);
      }
    }
    if (trash) await removeTree(trash).catch(() => {});
    return bundleDir;
  } catch (error) {
    if (error instanceof BundleArchiveError) throw error;
    const kind = classifyUnpackError(error);
    throw new BundleArchiveError(kind, (error as Error)?.message ?? String(error), { cause: error });
  } finally {
    await removeTree(staging).catch(() => {});
    await releaseLock(lock, deps.pid);
  }
}


/** What the person is shown while the archive unpacks (RubatoUpdateSplash.ts in the app). */
export interface UnpackUi {
  progress(progress: UnpackProgress): void;
  /** Shows the failure; resolves with the person's choice. */
  fail(error: BundleArchiveError): Promise<"retry" | "close">;
  /** The runtime is ready; the app goes on starting. */
  done(): void;
}

export type PrepareResult =
  | { readonly status: "none" }
  | { readonly status: "ready"; readonly bundleDir: string; readonly unpacked: boolean }
  | { readonly status: "closed" };

/**
 * Before the runtime is resolved: a build with an archive gets its unpacked folder into
 * `env.RUBATO_BUNDLE_DIR`, unpacking first when needed (with `createUi` shown only then).
 * Anything else is left alone. `closed` means the person chose Close after a failure.
 */
export async function prepareArchivedBundle(options: {
  readonly env: NodeJS.ProcessEnv;
  readonly resourcesPath: string | undefined;
  readonly home?: string;
  readonly createUi?: (manifest: ArchivedBundleManifest) => UnpackUi;
  readonly unpack?: typeof unpackArchivedBundle;
  readonly log?: (line: string) => void;
}): Promise<PrepareResult> {
  const log = options.log ?? (() => {});
  const unpack = options.unpack ?? unpackArchivedBundle;
  let ui: UnpackUi | null = null;
  let repair = false;
  for (;;) {
    let plan: ArchivedBundlePlan;
    try { plan = planArchivedBundle(options); } catch (error) {
      plan = { kind: "none" };
      const failure = error instanceof BundleArchiveError ? error : new BundleArchiveError(classifyUnpackError(error), String(error), { cause: error });
      log(`rubato bundle: ${failure.message}`);
      if (!options.createUi) throw failure;
      ui ??= options.createUi({ schema: 1, archive: "", version: "", commit: "", sha256: "", fileCount: null, unpackedBytes: null });
      if ((await ui.fail(failure)) === "close") return { status: "closed" };
      continue;
    }
    if (plan.kind === "none") { ui?.done(); return { status: "none" }; }
    if (plan.kind === "ready") {
      try {
        if (plan.manifest.schema === 2) {
          await preparePacks(options.resourcesPath!, plan.manifest, NodePath.dirname(plan.bundleDir), { log });
        } else await verifyUnpackedStageIntegrity(plan.bundleDir, plan.manifest.stageSha256);
        options.env[BUNDLE_DIR_ENV] = plan.bundleDir;
        ui?.done();
        return { status: "ready", bundleDir: plan.bundleDir, unpacked: false };
      } catch (error) {
        log(`rubato bundle: repairing ${plan.bundleDir}: ${String(error)}`);
        repair = true;
        plan = { ...plan, kind: "unpack", baseDir: NodePath.dirname(plan.bundleDir),
          archivePath: archiveInput(options.resourcesPath!, plan.manifest) };
      }
    }
    ui ??= options.createUi?.(plan.manifest) ?? null;
    const started = Date.now();
    let closed = false;
    try {
      const bundleDir = await unpack(plan, {
        log, forceFresh: repair, skipDonor: repair, onProgress: (progress) => ui?.progress(progress),
        ...(ui ? { retryPublish: async (error: BundleArchiveError) => {
          closed = (await ui!.fail(error)) === "close";
          return !closed;
        } } : {}),
      });
      log(`rubato bundle: unpacked ${plan.manifest.version} into ${bundleDir} in ${Date.now() - started} ms`);
      options.env[BUNDLE_DIR_ENV] = bundleDir;
      ui?.done();
      return { status: "ready", bundleDir, unpacked: true };
    } catch (error) {
      const failure = error instanceof BundleArchiveError ? error : new BundleArchiveError(classifyUnpackError(error), String(error), { cause: error });
      if (closed) return { status: "closed" };
      log(`rubato bundle: unpacking ${plan.archivePath} failed (${failure.kind}): ${failure.message}`);
      if (!ui) throw failure;
      if ((await ui.fail(failure)) === "close") return { status: "closed" };
    }
  }
}
