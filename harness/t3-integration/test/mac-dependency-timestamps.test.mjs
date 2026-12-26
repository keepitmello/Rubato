import assert from "node:assert/strict";
import { link, lstat, mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { test } from "node:test";
import { createRubatoBuilderConfig } from "../packaging/electron-builder.rubato.mjs";

test("release packaging stabilizes only timestamps of shipped Mac dependencies", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "rubato-pack-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, "Resources");
  const bundle = path.join(root, "rubato");
  const modules = path.join(bundle, "engine", "pi", "node_modules");
  const dep = path.join(modules, "worker.mjs");
  const shared = path.join(modules, "linked.mjs");
  const outside = path.join(dir, "external");
  const target = path.join(outside, "unchanged");
  const onlyViaDir = path.join(outside, "only-via-dir");
  const own = path.join(bundle, "bundle.json");
  const oldTime = new Date("2026-01-01T00:00:00Z");
  await mkdir(modules, { recursive: true });
  await mkdir(outside);
  for (const file of [dep, own, target, onlyViaDir]) {
    await writeFile(file, "same bytes");
    await utimes(file, oldTime, oldTime);
  }
  await link(target, shared);
  if (process.platform !== "win32") await symlink(outside, path.join(modules, "external-dir"));
  const mac = createRubatoBuilderConfig({ target: "darwin-arm64", stagedRubatoDir: bundle });
  const win = createRubatoBuilderConfig({ target: "win32-x64", stagedRubatoDir: bundle });
  assert.equal(win.afterPack, undefined);
  const hook = createRequire(import.meta.url)(mac.afterPack);
  await hook({ appOutDir: dir, packager: { getResourcesDir: () => root } });
  assert.equal((await lstat(dep)).mtime.toISOString(), "2000-01-01T00:00:00.000Z");
  assert.equal(await readFile(dep, "utf8"), "same bytes");
  for (const file of [own, target, shared, onlyViaDir]) assert.equal((await lstat(file)).mtimeMs, +oldTime);
});
