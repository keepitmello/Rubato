// @effect-diagnostics nodeBuiltinImport:off globalFetch:off globalDate:off globalConsole:off -- Plain Electron-side helper, outside the Effect runtime.
// On-demand download and SHA-256 verification for the Windows WSL runtime archive.
// Packaged Windows installers ship only `resources/wsl-runtime.tar.gz.sha256` (~65 B) instead of
// bundling the ~150-500 MB Linux tarball inside the NSIS installer. Users who never open a WSL
// environment pay 0 bytes; WSL users download the exact release asset once per SHA-256 and reuse
// it from `%LOCALAPPDATA%\Rubato\wsl-runtime\`. If a local `resources/wsl-runtime.tar.gz` exists
// (offline/embedded builds or tests), verify it before use without network access.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export const WSL_ARCHIVE_FILENAME = "wsl-runtime.tar.gz";
export const WSL_RELEASE_OWNER = "keepitmello";
export const WSL_RELEASE_REPO = "Rubato";
const SHA256_RE = /^[a-f0-9]{64}$/i;

export interface EnsureWslArchiveOptions {
  readonly resourcesPath: string;
  readonly expectedSha256: string;
  readonly version: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly fetchImpl?: typeof globalThis.fetch;
  readonly log?: (line: string) => void;
}

export interface EnsureWslArchiveResult {
  readonly path: string;
  readonly source: "bundled" | "cache" | "downloaded";
}

const inflightDownloads = new Map<string, Promise<EnsureWslArchiveResult>>();

/** `%LOCALAPPDATA%\Rubato\wsl-runtime` (or `~/AppData/Local/Rubato/wsl-runtime`). */
export function wslCacheDir(env: NodeJS.ProcessEnv = process.env, home: string = NodeOS.homedir()): string {
  const local = typeof env.LOCALAPPDATA === "string" && env.LOCALAPPDATA.trim() !== ""
    ? env.LOCALAPPDATA
    : NodePath.join(home, "AppData", "Local");
  return NodePath.join(local, "Rubato", "wsl-runtime");
}

export function wslArchiveDownloadUrl(version: string, env: NodeJS.ProcessEnv = process.env): string {
  const override = env.RUBATO_WSL_RUNTIME_URL?.trim();
  if (override) return override;
  const clean = version.trim().replace(/^v/i, "");
  return `https://github.com/${WSL_RELEASE_OWNER}/${WSL_RELEASE_REPO}/releases/download/v${encodeURIComponent(clean)}/${WSL_ARCHIVE_FILENAME}`;
}

async function hashFileSha256(filePath: string): Promise<string> {
  const hash = NodeCrypto.createHash("sha256");
  for await (const chunk of NodeFS.createReadStream(filePath)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex");
}

async function pruneOldCachedArchives(cacheDir: string, keepFileName: string): Promise<void> {
  let names: string[];
  try { names = await NodeFSP.readdir(cacheDir); } catch { return; }
  for (const name of names) {
    // Do not remove another download's temporary file or a runtime still in use.
    if (name === keepFileName || inflightDownloads.size > 1) continue;
    if (!/^wsl-runtime-[0-9a-f]+\.tar\.gz(?:\.tmp-.*)?$/i.test(name)) continue;
    const path = NodePath.join(cacheDir, name);
    const stat = await NodeFSP.lstat(path).catch(() => null);
    if (stat?.isFile() && Date.now() - stat.mtimeMs > 24 * 60 * 60_000) {
      await NodeFSP.rm(path, { force: true }).catch(() => {});
    }
  }
}

export async function ensureWslRuntimeArchive(options: EnsureWslArchiveOptions): Promise<EnsureWslArchiveResult> {
  const expected = options.expectedSha256.trim().toLowerCase();
  if (!SHA256_RE.test(expected)) {
    throw new Error(`Invalid WSL runtime SHA-256: ${options.expectedSha256}`);
  }
  const bundled = NodePath.join(options.resourcesPath, WSL_ARCHIVE_FILENAME);
  if (NodeFS.existsSync(bundled)) {
    if (await hashFileSha256(bundled) !== expected) throw new Error("Bundled WSL runtime SHA-256 mismatch");
    return { path: bundled, source: "bundled" };
  }

  const env = options.env ?? process.env;
  const cacheDir = wslCacheDir(env, options.home);
  const fileName = `wsl-runtime-${expected.slice(0, 16)}.tar.gz`;
  const cachedPath = NodePath.join(cacheDir, fileName);
  const inflightKey = `${cachedPath}:${expected}`;
  const existing = inflightDownloads.get(inflightKey);
  if (existing) return existing;

  const work = (async (): Promise<EnsureWslArchiveResult> => {
    const log = options.log ?? ((line: string) => console.log(`${new Date().toISOString()} ${line}`));
    if (NodeFS.existsSync(cachedPath)) {
      try {
        if ((await hashFileSha256(cachedPath)) === expected) {
          return { path: cachedPath, source: "cache" };
        }
      } catch {
        // Fall through and redownload a corrupted cache file.
      }
      await NodeFSP.rm(cachedPath, { force: true }).catch(() => {});
    }

    await NodeFSP.mkdir(cacheDir, { recursive: true });
    const url = wslArchiveDownloadUrl(options.version, env);
    const fetchImpl = options.fetchImpl ?? globalThis.fetch;
    const tempPath = NodePath.join(cacheDir, `${fileName}.tmp-${process.pid}-${Date.now()}`);
    log(`rubato wsl: downloading ${WSL_ARCHIVE_FILENAME} from ${url}`);
    try {
      const response = await fetchImpl(url, { redirect: "follow", signal: AbortSignal.timeout(30 * 60_000) });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} downloading ${WSL_ARCHIVE_FILENAME}`);
      }
      if (!response.body) {
        throw new Error(`Empty response body downloading ${WSL_ARCHIVE_FILENAME}`);
      }
      const hash = NodeCrypto.createHash("sha256");
      const source = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]);
      const out = NodeFS.createWriteStream(tempPath);
      const closed = new Promise<void>((resolve) => out.once("close", resolve));
      source.on("data", (chunk: Buffer) => { hash.update(chunk); });
      try {
        await pipeline(source, out);
      } finally {
        // On source failure, pipeline can reject before Windows releases the file.
        out.destroy();
        await closed;
      }
      const digest = hash.digest("hex").toLowerCase();
      if (digest !== expected) {
        throw new Error(`WSL runtime SHA-256 mismatch (downloaded ${digest}, expected ${expected})`);
      }
      await NodeFSP.rename(tempPath, cachedPath);
      void pruneOldCachedArchives(cacheDir, fileName);
      log(`rubato wsl: cached ${fileName}`);
      return { path: cachedPath, source: "downloaded" };
    } catch (error) {
      await NodeFSP.rm(tempPath, { force: true }).catch(() => {});
      throw error;
    }
  })().finally(() => {
    if (inflightDownloads.get(inflightKey) === work) inflightDownloads.delete(inflightKey);
  });

  inflightDownloads.set(inflightKey, work);
  return work;
}

export async function resolveRubatoWslArchive(options: {
  readonly isPackaged: boolean;
  readonly hasArchive: boolean;
  readonly archivePath: string;
  readonly archiveHash: string | null;
  readonly resourcesPath: string;
  readonly version: string;
  readonly env?: NodeJS.ProcessEnv;
}): Promise<{ readonly path: string; readonly error: string | null }> {
  if (!options.isPackaged || options.hasArchive || options.archiveHash === null) {
    return { path: options.archivePath, error: null };
  }
  try {
    const ensured = await ensureWslRuntimeArchive({
      resourcesPath: options.resourcesPath,
      expectedSha256: options.archiveHash,
      version: options.version,
      ...(options.env ? { env: options.env } : {}),
    });
    return { path: ensured.path, error: null };
  } catch (error) {
    return {
      path: options.archivePath,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
