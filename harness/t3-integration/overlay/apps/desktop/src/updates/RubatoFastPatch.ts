// @effect-diagnostics nodeBuiltinImport:off globalDate:off -- Electron main, outside the Effect runtime.
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { lstat, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { createFastPatchBootstrap, fastPatchDirectory, type FastPatchTuple } from "./RubatoFastPatchBootstrap.ts";
import { generationReady, packStore, prestageRubatoBundleV2, runtimeBaseDir, runtimePackReady } from "../rubato/RubatoBundleUnpack.ts";

export interface PatchPack {
  readonly kind: "deps" | "engine-deps" | "assets" | "app";
  readonly file: string;
  readonly bytes: number;
  readonly sha256: string;
}
export interface ShellAsars { readonly app: string; readonly server: string }
export interface PatchManifest {
  readonly shellAsars: ShellAsars;
  readonly version: string;
  readonly publishedAt: string;
  readonly sequence: number;
  readonly shellCompatHash: string;
  readonly runtimeManifestSha256: string;
  readonly packs: readonly PatchPack[];
  readonly signature: string;
}
export interface PatchPolicy {
  readonly shellAsars: ShellAsars;
  readonly now?: number;
  readonly currentVersion: string;
  readonly currentSequence: number;
  readonly localShellCompatHash: string;
  readonly bootstrapVersion: number;
}
export interface FastPatchOptions {
  readonly packStore: string;
  /** Both callbacks must belong to the installed shell, never a downloaded generation. */
  readonly policy: () => Promise<PatchPolicy>;
  readonly verifyFastPatchManifest: (input: unknown, policy: PatchPolicy) =>
    { ok: true; manifest: PatchManifest } | { ok: false; reason: string };
  readonly prestageRuntime: (resources: string, options: { expectedSha256: string }) => Promise<string>;
  readonly stagePendingActivation: (tuple: FastPatchTuple) => Promise<void>;
  /** Check the v2 unpacker's full digest receipt, not just the directory prefix. */
  readonly runtimePackReady: (directory: string, pack: PatchPack) => Promise<boolean>;
  readonly fetch?: typeof fetch;
  readonly yieldToForeground?: () => Promise<void>;
  readonly log?: (line: string) => void;
}
export type FastPatchResult = { eligible: false; reason: string } |
  { eligible: true; tuple: FastPatchTuple; activate: () => Promise<void> };

const digest = () => createHash("sha256");
const maxMetadata = 1024 * 1024;
const packDir = (root: string, p: PatchPack) => path.join(root, `${p.kind}-${p.sha256.slice(0, 12)}`);

async function* chunks(request: typeof fetch, url: string, limit: number) {
  const response = await request(url, { signal: AbortSignal.timeout(limit === maxMetadata ? 30_000 : 15 * 60_000) });
  if (!response.ok || !response.body) throw new Error("Asset unavailable");
  let bytes = 0;
  const reader = response.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      bytes += value.byteLength;
      if (bytes > limit) throw new Error("Oversize asset");
      yield value;
    }
  } finally { await reader.cancel().catch(() => {}); }
}
async function metadata(request: typeof fetch, url: string) {
  const parts: Uint8Array[] = [];
  for await (const chunk of chunks(request, url, maxMetadata)) parts.push(chunk);
  return Buffer.concat(parts);
}
async function download(request: typeof fetch, base: string, pack: PatchPack, file: string) {
  const hash = digest();
  let bytes = 0;
  await pipeline(chunks(request, base + pack.file, pack.bytes), async function* (source) {
    for await (const chunk of source) {
      hash.update(chunk);
      bytes += chunk.byteLength;
      yield chunk;
    }
  }, createWriteStream(file, { flags: "wx" }));
  if (bytes !== pack.bytes || hash.digest("hex") !== pack.sha256) throw new Error("Pack mismatch");
}

async function physicalDirectory(dir: string) {
  const st = await lstat(dir);
  if (!st.isDirectory() || st.isSymbolicLink()) return false;
  const canonicalParent = await realpath(path.dirname(dir));
  return path.relative(path.join(canonicalParent, path.basename(dir)), await realpath(dir)) === "";
}

export function createRubatoFastPatch(options: FastPatchOptions) {
  const request = options.fetch ?? fetch;
  let flight: { version: string; result: Promise<FastPatchResult> } | undefined;

  async function prepare(version: string): Promise<FastPatchResult> {
    if (!/^\d+\.\d+\.\d+$/.test(version)) return { eligible: false, reason: "invalid-version" };
    const start = Date.now();
    const base = `https://github.com/keepitmello/Rubato/releases/download/v${version}/`;
    const raw = await metadata(request, base + "windows-fast-patch.json");
    const checked = options.verifyFastPatchManifest(JSON.parse(raw.toString("utf8")), await options.policy());
    if (!checked.ok) return { eligible: false, reason: checked.reason };
    const m = checked.manifest;
    if (m.version !== version) return { eligible: false, reason: "target-mismatch" };
    const runtime = await metadata(request, base + "windows-fast-patch-runtime.json");
    if (digest().update(runtime).digest("hex") !== m.runtimeManifestSha256) throw new Error("Runtime mismatch");
    const generation = JSON.parse(runtime.toString("utf8"));
    if (generation.version !== version || generation.schema !== 2 || generation.packs?.length !== 4 ||
        !generation.packs.every((p: PatchPack & { archiveBytes: number }) => m.packs.some(s =>
          s.kind === p.kind && s.file === p.file && s.sha256 === p.sha256 && s.bytes === p.archiveBytes))) {
      throw new Error("Runtime descriptors disagree");
    }
    const root = options.packStore;
    await mkdir(root, { recursive: true });
    if (!await physicalDirectory(root)) throw new Error("Redirected pack store");
    const temp = await mkdtemp(path.join(root, ".stage-"));
    let downloaded = 0;
    try {
      await writeFile(path.join(temp, "rubato-bundle.json"), runtime, { flag: "wx" });
      // One stream at a time. Never repair a corrupt or colliding immutable slot in place.
      for (const pack of m.packs) {
        await options.yieldToForeground?.();
        const dir = packDir(root, pack);
        const existing = await lstat(dir).catch((e: NodeJS.ErrnoException) => {
          if (e.code !== "ENOENT") throw e;
          return null;
        });
        if (existing) {
          if (!existing.isDirectory() || !await options.runtimePackReady(dir, pack)) {
            throw new Error("Invalid cached pack");
          }
          continue;
        }
        await download(request, base, pack, path.join(temp, pack.file));
        downloaded += pack.bytes;
      }
      const bundleDir = await options.prestageRuntime(temp, { expectedSha256: m.runtimeManifestSha256 });
      const tuple = { version, sequence: m.sequence, shellCompatHash: m.shellCompatHash, bundleDir,
        manifest: m, runtimeManifest: runtime.toString("base64") };
      options.log?.(`Fast patch ${version}: ${downloaded} pack bytes staged in ${Date.now() - start} ms`);
      return { eligible: true, tuple, activate: async () => {
        // The install may happen days later, after expiry or after a different shell was installed.
        if (!options.verifyFastPatchManifest(m, await options.policy()).ok) throw new Error("Stale patch");
        await options.stagePendingActivation(tuple);
      } };
    } finally { await rm(temp, { recursive: true, force: true }); }
  }

  return function prepareFastPatch(version: string): Promise<FastPatchResult> {
    if (flight) return flight.version === version ? flight.result : Promise.resolve({ eligible: false, reason: "busy" });
    const result = prepare(version).catch((error: unknown) => {
      const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      options.log?.(`Fast patch ${version} fell back to installer (${detail.replace(/https?:\/\/\S+/gi, "[url]")})`);
      return { eligible: false as const, reason: "staging-failed" };
    }).finally(() => { flight = undefined; });
    flight = { version, result };
    return result;
  };
}

/** The pointer is not a trust root. Re-derive its paths from the signed manifest before executing anything. */
export function createTupleAuthenticator(options: Pick<FastPatchOptions, "verifyFastPatchManifest"> & {
  readonly shellVersion: string;
  readonly shellAsars: ShellAsars;
  readonly shellCompatHash: string;
  readonly bootstrapVersion: number;
  readonly runtimeRoot: string;
  readonly generationReady: (directory: string, generationSha256: string) => Promise<boolean>;
}) {
  return async (tuple: FastPatchTuple, confirmed: boolean): Promise<boolean> => {
    const m = tuple.manifest;
    // Expiry limits new installations. A known-good version must still boot offline months later.
    const verified = options.verifyFastPatchManifest(m, {
      shellAsars: options.shellAsars, currentVersion: options.shellVersion, currentSequence: 0, bootstrapVersion: options.bootstrapVersion,
      localShellCompatHash: options.shellCompatHash, ...(confirmed ? { now: Date.parse(m.publishedAt) } : {}),
    });
    if (!verified.ok) return false;
    const runtime = Buffer.from(tuple.runtimeManifest, "base64");
    if (digest().update(runtime).digest("hex") !== m.runtimeManifestSha256) return false;
    const generation = JSON.parse(runtime.toString("utf8"));
    if (generation.version !== m.version || generation.schema !== 2 || !/^[a-f0-9]{64}$/.test(generation.sha256) ||
        tuple.bundleDir !== path.join(options.runtimeRoot, `v2-${generation.sha256.slice(0, 12)}`) ||
        !await physicalDirectory(tuple.bundleDir) || !await options.generationReady(tuple.bundleDir, generation.sha256)) return false;
    return true;
  };
}

interface FixedShell {
  readonly shellVersion: string;
  readonly shellCompatHash: string;
  readonly shellAsars: ShellAsars;
  readonly verifyFastPatchManifest: FastPatchOptions["verifyFastPatchManifest"];
}

/** Resolve once per main process. The renderer and RPC gates cannot promote a different launch. */
export async function openWindowsPatchSession(shell: FixedShell, env: NodeJS.ProcessEnv, request = fetch) {
  const runtimeRoot = runtimeBaseDir(env);
  const shared = { ...shell, runtimeRoot, generationReady, bootstrapVersion: 1 };
  const boot = createFastPatchBootstrap({ directory: fastPatchDirectory(env), authenticate: createTupleAuthenticator(shared) });
  const launch = await boot.resolveLaunchTuple({ ...shell, maxPendingAttempts: 1 });
  const prepare = createRubatoFastPatch({ ...shared, fetch: request, packStore: packStore(runtimeRoot), runtimePackReady,
    prestageRuntime: (dir, options) => prestageRubatoBundleV2(dir, { ...options, env }),
    stagePendingActivation: boot.stagePendingActivation,
    policy: async () => ({ currentVersion: launch.effectiveVersion, currentSequence: launch.highestAcceptedSequence,
      localShellCompatHash: shell.shellCompatHash, shellAsars: shell.shellAsars, bootstrapVersion: shared.bootstrapVersion }),
    log: line => console.info(line),
  });
  const renderer = Promise.withResolvers<void>();
  const pending = launch.pending ? launch.tuple : null;
  return {
    bundleDir: launch.tuple?.bundleDir,
    fastPatch: { effectiveVersion: launch.effectiveVersion, prepare },
    pending: pending !== null,
    rendererReady: renderer.resolve,
    confirm: (rpcReady: Promise<void>) => pending ? boot.confirmAfterHealth(pending.tupleId, renderer.promise, rpcReady) : Promise.resolve([]),
  };
}

export type WindowsPatchSession = Awaited<ReturnType<typeof openWindowsPatchSession>>;

/** Called only on packaged Windows, under Electron's single-instance lock. No runtime imports here. */
export async function openInstalledWindowsPatch(resources: string, shellVersion: string) {
  const fixed = path.join(resources, "app.asar", "rubato-fixed", "fast-patch-manifest.mjs");
  const verifier = await import(/* @vite-ignore */ pathToFileURL(fixed).href) as {
    hashInstalledShell: (resources: string, versions: Record<string, string>) => Promise<string>;
    hashInstalledAsars: (resources: string, fs: unknown) => Promise<ShellAsars>;
    verifyFastPatchManifest: FastPatchOptions["verifyFastPatchManifest"];
  };
  const originalFs: unknown = createRequire(fixed)("original-fs");
  const [shellAsars, shellCompatHash] = await Promise.all([
    verifier.hashInstalledAsars(resources, originalFs),
    promisify(execFile)(path.join(resources, "engine", "node.exe"), ["-p", "process.versions.node"], {
      windowsHide: true, timeout: 10_000, encoding: "utf8", env: { SystemRoot: process.env.SystemRoot },
    }).then(({ stdout }) => verifier.hashInstalledShell(resources, {
      electronVersion: process.versions.electron, nodeVersion: stdout.trim(), arch: process.arch, abi: process.versions.modules,
    })),
  ]);
  return openWindowsPatchSession({ shellVersion, shellCompatHash, shellAsars,
    verifyFastPatchManifest: verifier.verifyFastPatchManifest }, process.env);
}
