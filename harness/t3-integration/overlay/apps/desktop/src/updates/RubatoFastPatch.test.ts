// @effect-diagnostics nodeBuiltinImport:off -- Isolated download fixtures.
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { createRubatoFastPatch, createTupleAuthenticator, type FastPatchOptions, type PatchPack } from "./RubatoFastPatch.ts";

const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { force: true, recursive: true }); });
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
async function setup() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "rb-stage-")));
  dirs.push(root);
  const packs: PatchPack[] = (["deps", "engine-deps", "assets", "app"] as const)
    .map(kind => ({ kind, file: `${kind}.pack`, bytes: kind.length, sha256: sha(kind) }));
  const version = "1.0.1";
  const runtime = JSON.stringify({ schema: 2, version, sha256: sha("gen"), packs: packs.slice(0, 4).map(p => ({ ...p, archiveBytes: p.bytes })) });
  const shellAsars = { app: sha("desktop"), server: sha("server") };
  const manifest = { shellAsars, version, sequence: 1, shellCompatHash: sha("shell"), runtimeManifestSha256: sha(runtime), packs,
    signature: "valid", publishedAt: "2026-12-01T00:00:00Z" };
  const files = new Map<string, string>(packs.map(p => [p.file, p.kind]));
  files.set("windows-fast-patch.json", JSON.stringify(manifest));
  files.set("windows-fast-patch-runtime.json", runtime);
  const requested: string[] = [];
  const packStore = path.join(root, "packs");
  await mkdir(path.join(packStore, `deps-${sha("deps").slice(0, 12)}`), { recursive: true });
  const prestageRuntime = vi.fn(async (dir: string, { expectedSha256 }: { expectedSha256: string }) => {
    expect(sha(await readFile(path.join(dir, "rubato-bundle.json"), "utf8"))).toBe(expectedSha256);
    expect(await readdir(dir)).not.toContain("deps.pack");
    const bundle = path.join(root, `v2-${sha("gen").slice(0, 12)}`);
    await mkdir(bundle, { recursive: true });
    return bundle;
  });
  const stagePendingActivation = vi.fn(async () => {});
  const opts: FastPatchOptions = { packStore, stagePendingActivation, prestageRuntime,
    policy: async () => ({ shellAsars, currentVersion: "1.0.0", currentSequence: 0, bootstrapVersion: 1, localShellCompatHash: manifest.shellCompatHash }),
    verifyFastPatchManifest: (input, policy) => JSON.stringify(input) === JSON.stringify(manifest) && policy.currentSequence < 1 ?
      { ok: true, manifest } : { ok: false, reason: "signature" },
    runtimePackReady: async (_, p) => p.kind === "deps",
    fetch: async url => {
      const name = String(url).split("/").pop()!;
      requested.push(name);
      return new Response(files.get(name));
    },
  };
  return { version, files, opts, requested, manifest, root, prestageRuntime, stagePendingActivation };
}

it("coalesces requests, skips only receipt hits, stages once and authenticates immutable payload paths", async () => {
  const f = await setup();
  const prepare = createRubatoFastPatch(f.opts);
  const first = prepare(f.version);
  expect(prepare(f.version)).toBe(first);
  const result = await first;
  if (!result.eligible) throw new Error(result.reason);
  expect(f.requested).not.toContain("deps.pack");
  expect(f.prestageRuntime).toHaveBeenCalledTimes(1);
  expect(f.stagePendingActivation).not.toHaveBeenCalled();
  await result.activate();
  expect(f.stagePendingActivation).toHaveBeenCalledTimes(1);
  const check = createTupleAuthenticator({ ...f.opts, shellAsars: f.manifest.shellAsars, shellVersion: "1.0.0", shellCompatHash: f.manifest.shellCompatHash,
    bootstrapVersion: 1, runtimeRoot: f.root, generationReady: async () => true });
  expect(await check(result.tuple, true)).toBe(true);
  expect(await check({ ...result.tuple, bundleDir: f.root }, true)).toBe(false);
  expect(await check({ ...result.tuple, runtimeManifest: "bad" }, true)).toBe(false);
});

it.each([["windows-fast-patch.json", "{}"], ["windows-fast-patch-runtime.json", "{}"], ["app.pack", "bad"],
  ["app.pack", "ap"], ["app.pack", "apps"]])("rejects invalid %s (%s) before staging", async (file, data) => {
  const f = await setup();
  f.files.set(file, data);
  expect((await createRubatoFastPatch(f.opts)(f.version)).eligible).toBe(false);
  expect(f.prestageRuntime).not.toHaveBeenCalled();
  expect((await readdir(f.opts.packStore)).some(n => n.startsWith(".stage-"))).toBe(false);
});

it("accepts ancestor symlinked parents for packStore/bundleDir while rejecting redirected leaf directories", async () => {
  const f = await setup();
  const aliasHost = await mkdtemp(path.join(tmpdir(), "rb-fp-alias-"));
  dirs.push(aliasHost);
  const aliasedRoot = path.join(aliasHost, "root-link");
  await symlink(f.root, aliasedRoot, "junction");
  const aliasedPackStore = path.join(aliasedRoot, "packs");
  const result = await createRubatoFastPatch({ ...f.opts, packStore: aliasedPackStore })(f.version);
  expect(result.eligible).toBe(true);
  if (!result.eligible) return;
  const check = createTupleAuthenticator({
    ...f.opts,
    shellAsars: f.manifest.shellAsars,
    shellVersion: "1.0.0",
    shellCompatHash: f.manifest.shellCompatHash,
    bootstrapVersion: 1,
    runtimeRoot: aliasedRoot,
    generationReady: async () => true,
  });
  const aliasedTuple = { ...result.tuple, bundleDir: path.join(aliasedRoot, path.basename(result.tuple.bundleDir)) };
  expect(await check(aliasedTuple, true)).toBe(true);

  // Direct symlink at the packStore leaf itself must still be rejected.
  const redirectedLeaf = path.join(aliasHost, "leaf-link");
  await symlink(f.opts.packStore, redirectedLeaf, "junction");
  const bad = await createRubatoFastPatch({ ...f.opts, packStore: redirectedLeaf })(f.version);
  expect(bad.eligible).toBe(false);
});
