// @effect-diagnostics nodeBuiltinImport:off -- Isolated pointer fixtures.
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vite-plus/test";
import { createFastPatchBootstrap, type FastPatchTuple } from "./RubatoFastPatchBootstrap.ts";

const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { force: true, recursive: true }); });
const shell = { shellVersion: "1.0.0", shellCompatHash: "shell" };
function tuple(sequence: number): FastPatchTuple {
  const identity = { sequence, version: `1.0.${sequence}`, shellCompatHash: shell.shellCompatHash };
  return { ...identity, bundleDir: `/rt/${sequence}`, runtimeManifest: "", manifest: { ...identity,
    shellAsars: { app: "app", server: "server" }, signature: "valid", publishedAt: "", packs: [], runtimeManifestSha256: "" } };
}
async function setup(renameFile = rename) {
  const directory = await mkdtemp(path.join(tmpdir(), "rb-boot-"));
  dirs.push(directory);
  const file = path.join(directory, "fast-patch-state.json");
  const bootstrap = createFastPatchBootstrap({ directory, renameFile,
    authenticate: async t => t.manifest.signature === "valid" && t.bundleDir === tuple(t.sequence).bundleDir });
  async function promote(n: number) {
    await bootstrap.stagePendingActivation(tuple(n));
    const launch = await bootstrap.resolveLaunchTuple(shell);
    return bootstrap.confirmBootHealthy(launch.tuple!.tupleId);
  }
  return { ...bootstrap, file, promote, state: async () => JSON.parse(await readFile(file, "utf8")) };
}

it("commits only after renderer and RPC health, retaining a previous generation", async () => {
  const boot = await setup();
  await boot.promote(1);
  await boot.stagePendingActivation(tuple(2));
  const launch = await boot.resolveLaunchTuple(shell);
  const id = launch.tuple!.tupleId;
  await boot.confirmBootHealthy("wrong-id");
  await expect(boot.confirmAfterHealth(id, Promise.resolve(), Promise.reject(new Error("rpc")))).rejects.toThrow("rpc");
  expect((await boot.state()).current.sequence).toBe(1);
  await boot.confirmAfterHealth(id, Promise.resolve(), Promise.resolve());
  expect((await boot.state()).previous.sequence).toBe(1);
  expect(await boot.promote(3)).toEqual([tuple(1).bundleDir]);
});

it("rolls back two failed launches, rejects replay and invalidates stale tuples after NSIS", async () => {
  const boot = await setup();
  await boot.promote(1);
  await boot.stagePendingActivation(tuple(2));
  for (const attempts of [1, 2]) expect((await boot.resolveLaunchTuple(shell)).tuple?.attempts).toBe(attempts);
  expect((await boot.resolveLaunchTuple(shell)).effectiveVersion).toBe(tuple(1).version);
  expect((await boot.state()).lastRollback.reason).toBe("boot-failed");
  await expect(boot.stagePendingActivation(tuple(2))).rejects.toThrow();
  expect((await boot.resolveLaunchTuple({ ...shell, shellVersion: "2.0.0" })).effectiveVersion).toBe("2.0.0");
  expect((await boot.state()).current).toBeNull();
  await boot.stagePendingActivation(tuple(3));
  expect((await boot.resolveLaunchTuple({ ...shell, shellCompatHash: "new" })).tuple).toBeNull();
});

it("retries locked renames and never follows modified paths or a corrupt journal", async () => {
  let count = 0;
  const boot = await setup(async (a, b) => {
    if (++count < 3) throw Object.assign(new Error(), { code: count === 1 ? "EBUSY" : "EPERM" });
    await rename(a, b);
  });
  await boot.stagePendingActivation(tuple(1));
  expect(count).toBe(3);
  const state = await boot.state();
  state.pending.bundleDir = "/outside";
  await writeFile(boot.file, JSON.stringify(state));
  expect((await boot.resolveLaunchTuple(shell)).tuple).toBeNull();
  await writeFile(boot.file, "broken");
  expect((await boot.resolveLaunchTuple(shell)).tuple).toBeNull();
  await expect(boot.stagePendingActivation(tuple(2))).rejects.toThrow();
});
