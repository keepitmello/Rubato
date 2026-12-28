import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, readFile, readlink, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import {
  BUNDLE_ARCHIVE_FILENAME,
  BUNDLE_ARCHIVE_MANIFEST,
  BUNDLE_ARCHIVE_SCHEMA,
  extractBundleArchive,
  packBundleArchive,
  readBundleArchiveManifest,
  validateBundleArchiveManifest,
} from "../../src/bundle-archive.mjs";

function makeRawUstarHeader({ name, mode = 0o644, size = 0, typeflag = "0", linkname = "" }) {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, "utf8");
  header.write(mode.toString(8).padStart(7, "0") + "\0", 100, 8, "ascii");
  header.write("0000000\0", 108, 8, "ascii");
  header.write("0000000\0", 116, 8, "ascii");
  header.write(size.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii");
  header.write("00000000000\0", 136, 12, "ascii");
  header.fill(0x20, 148, 156);
  header[156] = typeflag.charCodeAt(0);
  if (linkname) header.write(linkname, 157, 100, "utf8");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += header[i];
  header.write(sum.toString(8).padStart(6, "0"), 148, 6, "ascii");
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

function makeMaliciousZst(entries) {
  const parts = [];
  for (const entry of entries) {
    const data = entry.data ? Buffer.from(entry.data) : Buffer.alloc(0);
    parts.push(
      makeRawUstarHeader({
        name: entry.name,
        mode: entry.mode ?? 0o644,
        size: data.length,
        typeflag: entry.typeflag ?? "0",
        linkname: entry.linkname ?? "",
      }),
    );
    if (data.length > 0) {
      parts.push(data);
      const pad = (512 - (data.length % 512)) % 512;
      if (pad > 0) parts.push(Buffer.alloc(pad));
    }
  }
  parts.push(Buffer.alloc(1024));
  return zstdCompressSync(Buffer.concat(parts));
}

test("packBundleArchive & extractBundleArchive: deterministic round-trip with manifest, large files, permissions, empty files, and progress", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "rubato-bundle-archive-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const src = path.join(root, "src");
  await mkdir(path.join(src, "nested/sub"), { recursive: true });
  await mkdir(path.join(src, "empty-dir"), { recursive: true });

  await writeFile(
    path.join(src, "bundle.json"),
    JSON.stringify({
      version: "0.1.44",
      commit: "abcdef123456",
      t3Commit: "9876543210ff",
      platform: "win32",
      arch: "x64",
      builtAt: "2026-12-09T00:00:00.000Z",
    }),
  );
  await writeFile(path.join(src, "hello.txt"), "hello rubato\n");
  await writeFile(path.join(src, "empty.bin"), Buffer.alloc(0));
  const largeBuf = Buffer.alloc(700 * 1024, 0x5a);
  for (let i = 0; i < largeBuf.length; i += 97) largeBuf[i] = i & 0xff;
  await writeFile(path.join(src, "nested/large.bin"), largeBuf);
  const scriptPath = path.join(src, "nested/sub/run.sh");
  await writeFile(scriptPath, "#!/bin/sh\necho ok\n");
  if (process.platform !== "win32") {
    await chmod(scriptPath, 0o755);
    await chmod(path.join(src, "hello.txt"), 0o600);
    await symlink("../hello.txt", path.join(src, "nested/hello-link.txt"));
  }

  const out1 = path.join(root, "out1");
  const out2 = path.join(root, "out2");
  const res1 = await packBundleArchive(src, {
    archivePath: path.join(out1, BUNDLE_ARCHIVE_FILENAME),
    manifestPath: path.join(out1, BUNDLE_ARCHIVE_MANIFEST),
  });
  const res2 = await packBundleArchive(src, {
    archivePath: path.join(out2, BUNDLE_ARCHIVE_FILENAME),
    manifestPath: path.join(out2, BUNDLE_ARCHIVE_MANIFEST),
  });

  // Deterministic archive bytes & SHA-256
  assert.equal(res1.sha256, res2.sha256);
  assert.equal(res1.archiveBytes, res2.archiveBytes);
  assert.deepEqual(
    await readFile(path.join(out1, BUNDLE_ARCHIVE_FILENAME)),
    await readFile(path.join(out2, BUNDLE_ARCHIVE_FILENAME)),
  );

  // Manifest schema & readBundleArchiveManifest
  const manifest = await readBundleArchiveManifest(out1);
  assert.deepEqual(validateBundleArchiveManifest(manifest), []);
  assert.equal(manifest.schema, BUNDLE_ARCHIVE_SCHEMA);
  assert.equal(manifest.archive, BUNDLE_ARCHIVE_FILENAME);
  assert.equal(manifest.version, "0.1.44");
  assert.equal(manifest.commit, "abcdef123456");
  assert.equal(manifest.t3Commit, "9876543210ff");
  assert.equal(manifest.platform, "win32");
  assert.equal(manifest.arch, "x64");
  assert.equal(manifest.sha256, res1.sha256);
  assert.equal(manifest.archiveBytes, res1.archiveBytes);
  assert.equal(manifest.fileCount, process.platform !== "win32" ? 6 : 5);
  assert.ok(manifest.unpackedBytes > 700 * 1024);

  // Missing manifest returns null
  assert.equal(await readBundleArchiveManifest(path.join(root, "does-not-exist")), null);

  // Extract with progress reporting
  const dest = path.join(root, "extracted");
  const progressEvents = [];
  const extracted = await extractBundleArchive(path.join(out1, BUNDLE_ARCHIVE_FILENAME), dest, {
    expectedSha256: manifest.sha256,
    totalFiles: manifest.fileCount,
    totalBytes: manifest.unpackedBytes,
    onProgress: (p) => progressEvents.push(p),
  });

  assert.equal(extracted.sha256, manifest.sha256);
  assert.equal(extracted.filesExtracted, manifest.fileCount);
  assert.equal(extracted.bytesExtracted, manifest.unpackedBytes);
  assert.equal(extracted.archiveBytes, manifest.archiveBytes);
  assert.equal(await readFile(path.join(dest, "hello.txt"), "utf8"), "hello rubato\n");
  assert.equal((await readFile(path.join(dest, "empty.bin"))).length, 0);
  assert.deepEqual(await readFile(path.join(dest, "nested/large.bin")), largeBuf);
  assert.ok((await stat(path.join(dest, "empty-dir"))).isDirectory());

  if (process.platform !== "win32") {
    assert.equal((await stat(path.join(dest, "nested/sub/run.sh"))).mode & 0o777, 0o755);
    assert.equal((await stat(path.join(dest, "hello.txt"))).mode & 0o777, 0o600);
    const linkStat = await lstat(path.join(dest, "nested/hello-link.txt"));
    assert.equal(linkStat.isSymbolicLink(), true);
    assert.equal(await readlink(path.join(dest, "nested/hello-link.txt")), "../hello.txt");
  }

  // Progress reports monotonically increasing fraction ending at 1
  assert.ok(progressEvents.length >= 2);
  for (let i = 1; i < progressEvents.length; i++) {
    assert.ok(progressEvents[i].fraction >= progressEvents[i - 1].fraction);
  }
  assert.equal(progressEvents.at(-1).fraction, 1);
  assert.equal(progressEvents.at(-1).filesExtracted, manifest.fileCount);
});

test("bundle-archive: PAX extended headers round-trip >260-char paths and UTF-8 filenames", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "rubato-bundle-pax-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const src = path.join(root, "src");
  const longRel = [
    "node_modules",
    "@very-long-scope-name-for-windows-path-testing",
    "package-with-a-deeply-nested-structure-exceeding-ustar-limits",
    "dist",
    "sub-directory-segment-alpha-0123456789abcdef",
    "sub-directory-segment-beta-0123456789abcdef",
    "sub-directory-segment-gamma-0123456789abcdef",
    "sub-directory-segment-delta-0123456789abcdef",
    "deeply-nested-target-file-over-260-characters.mjs",
  ].join("/");
  assert.ok(longRel.length > 260, `expected >260 chars, got ${longRel.length}`);

  const utf8Rel = "한글-경로/日本語/café-🚀-노트.txt";

  await mkdir(path.dirname(path.join(src, longRel)), { recursive: true });
  await mkdir(path.dirname(path.join(src, utf8Rel)), { recursive: true });
  await writeFile(path.join(src, longRel), "export const longPathOk = true;\n");
  await writeFile(path.join(src, utf8Rel), "안녕하세요 루바토\n");

  const archivePath = path.join(root, BUNDLE_ARCHIVE_FILENAME);
  const packed = await packBundleArchive(src, {
    archivePath,
    manifestPath: path.join(root, BUNDLE_ARCHIVE_MANIFEST),
    manifestMeta: { version: "0.1.44", commit: "abc", t3Commit: null, platform: "win32", arch: "x64" },
  });
  assert.equal(packed.manifest.t3Commit, null);

  const dest = path.join(root, "dest");
  await extractBundleArchive(archivePath, dest, { expectedSha256: packed.sha256 });

  assert.equal(await readFile(path.join(dest, longRel), "utf8"), "export const longPathOk = true;\n");
  assert.equal(await readFile(path.join(dest, utf8Rel), "utf8"), "안녕하세요 루바토\n");
});

test("bundle-archive: rejects SHA-256 mismatch and truncated/corrupted archives", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "rubato-bundle-corrupt-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const src = path.join(root, "src");
  await mkdir(src, { recursive: true });
  await writeFile(path.join(src, "file.txt"), "integrity-check-payload\n".repeat(100));

  const archivePath = path.join(root, BUNDLE_ARCHIVE_FILENAME);
  const packed = await packBundleArchive(src, { archivePath });

  const wrongSha = "0".repeat(64);
  await assert.rejects(
    extractBundleArchive(archivePath, path.join(root, "dest-bad-sha"), { expectedSha256: wrongSha }),
    /SHA-256 mismatch/,
  );

  // Truncated zstd archive
  const raw = await readFile(archivePath);
  const truncatedPath = path.join(root, "truncated.tar.zst");
  await writeFile(truncatedPath, raw.subarray(0, Math.max(1, Math.floor(raw.length / 2))));
  await assert.rejects(extractBundleArchive(truncatedPath, path.join(root, "dest-trunc")));

  // Valid zstd stream wrapping a truncated tar (missing EOF blocks)
  const truncatedTarZst = path.join(root, "truncated-tar.tar.zst");
  const onlyHeader = makeRawUstarHeader({ name: "cut.txt", size: 100 });
  await writeFile(truncatedTarZst, zstdCompressSync(onlyHeader));
  await assert.rejects(extractBundleArchive(truncatedTarZst, path.join(root, "dest-trunc-tar")), /Truncated/);
});

test("bundle-archive: strictly rejects path traversal, absolute paths, drive letters, backslashes, and symlink escapes", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "rubato-bundle-sec-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const badCases = [
    { label: "parent traversal", entries: [{ name: "../escape.txt", data: "pwn" }] },
    { label: "nested traversal", entries: [{ name: "a/../../escape.txt", data: "pwn" }] },
    { label: "absolute posix", entries: [{ name: "/etc/passwd", data: "pwn" }] },
    { label: "windows drive", entries: [{ name: "C:/Windows/evil.txt", data: "pwn" }] },
    { label: "backslash traversal", entries: [{ name: "a\\..\\..\\evil.txt", data: "pwn" }] },
    { label: "symlink absolute escape", entries: [{ name: "link", typeflag: "2", linkname: "/etc/passwd" }] },
    { label: "symlink relative escape", entries: [{ name: "sub/link", typeflag: "2", linkname: "../../outside" }] },
    {
      label: "write through symlink ancestor",
      entries: [
        { name: "dirlink", typeflag: "2", linkname: "realdir" },
        { name: "dirlink/evil.txt", data: "pwn" },
      ],
    },
    {
      label: "overwrite file through symlink target",
      entries: [
        { name: "target.txt", data: "original" },
        { name: "link.txt", typeflag: "2", linkname: "target.txt" },
        { name: "link.txt", data: "overwritten" },
      ],
    },
    {
      label: "malformed non-numeric PAX record length",
      entries: [
        { name: "PaxHeaders/bad", typeflag: "x", data: "12abc path=x\n" },
        { name: "fallback.txt", data: "ok" },
      ],
    },
  ];

  for (const [idx, c] of badCases.entries()) {
    const zstPath = path.join(root, `bad-${idx}.tar.zst`);
    const buf = makeMaliciousZst(c.entries);
    await writeFile(zstPath, buf);
    const sha = createHash("sha256").update(buf).digest("hex");
    await assert.rejects(
      extractBundleArchive(zstPath, path.join(root, `dest-${idx}`), { expectedSha256: sha }),
      /Unsafe|Invalid|Malformed/,
      `Expected rejection for ${c.label}`,
    );
  }
});

test("bundle-archive: records >1MiB largeFiles digests in manifest and rejects invalid largeFiles entries", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "rubato-bundle-large-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const src = path.join(root, "src");
  await mkdir(path.join(src, "engine", "pi"), { recursive: true });
  const smallBuf = Buffer.from("small file\n");
  const largeBuf = Buffer.alloc(1_200_000, 0x5a);
  await writeFile(path.join(src, "small.txt"), smallBuf);
  await writeFile(path.join(src, "engine", "pi", "big.node"), largeBuf);

  const packed = await packBundleArchive(src, {
    archivePath: path.join(root, BUNDLE_ARCHIVE_FILENAME),
    manifestPath: path.join(root, BUNDLE_ARCHIVE_MANIFEST),
    manifestMeta: { version: "0.2.7", commit: "deadbeef", t3Commit: null, platform: "win32", arch: "x64" },
  });

  const expectedLargeSha = createHash("sha256").update(largeBuf).digest("hex");
  assert.deepEqual(packed.manifest.largeFiles, {
    "engine/pi/big.node": { size: largeBuf.length, sha256: expectedLargeSha },
  });
  assert.deepEqual(validateBundleArchiveManifest(packed.manifest), []);

  const invalidManifest = {
    ...packed.manifest,
    largeFiles: { "engine/pi/big.node": { size: -1, sha256: "not-hex" } },
  };
  assert.ok(validateBundleArchiveManifest(invalidManifest).length > 0);
});

test("source edits leave the dependency prefix intact and the manifest seals the stage receipt", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "rubato-blockmap-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const src = path.join(root, "source");
  await mkdir(path.join(src, "node_modules", "dep"), { recursive: true });
  await mkdir(path.join(src, "engine", "pi"), { recursive: true });
  await writeFile(path.join(src, "engine/pi/rubato-pi-stage.json"), "{}");
  const { randomBytes } = await import("node:crypto");
  await writeFile(path.join(src, "node_modules/dep/index.js"), randomBytes(768 * 1024));
  const build = async (v) => {
    await writeFile(path.join(src, "engine/pi/rubato-task.js"), v.repeat(1024 * 1024 + 1));
    await writeFile(path.join(src, "a.js"), `export default '${v}'`);
    const archivePath = path.join(root, `${v}.zst`);
    const { manifest } = await packBundleArchive(src, { archivePath, manifestMeta: { platform: "win32" } });
    assert.ok(validateBundleArchiveManifest({ ...manifest, stageSha256: "bad" }).some((error) => error.includes("stageSha256")));
    assert.equal(manifest.stageSha256, createHash("sha256").update("{}").digest("hex"));
    await extractBundleArchive(archivePath, path.join(root, v), { expectedSha256: manifest.sha256 });
    assert.equal(await readFile(path.join(root, v, "a.js"), "utf8"), `export default '${v}'`);
    return readFile(archivePath);
  };
  const a = await build("a"), b = await build("a-longer-edit");
  for (const bytes of [a, b]) {
    assert.notDeepEqual(bytes.subarray(-9), zstdCompressSync(Buffer.alloc(0)), "no trailing empty zstd frame");
  }
  const tar = zstdDecompressSync(a);
  const dep = tar.indexOf("node_modules/dep/index.js");
  assert.ok(dep >= 0 && tar.indexOf("engine/pi/rubato-task.js") > dep);
  assert.deepEqual(a.subarray(0, 512 * 1024), b.subarray(0, 512 * 1024));
});

test('v2 Windows packs partition the staged layout, reject links, and bind mount declarations and counts', async t => {
  const { packWindowsBundleV2, WINDOWS_PACK_MOUNTS, windowsPackFile } = await import('../../src/bundle-archive.mjs');
  const root = await mkdtemp(path.join(tmpdir(), 'rb-v2-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'src');
  const outputDir = path.join(root, 'packs');
  const options = { outputDir, manifestMeta: { version: '1', commit: '2', platform: 'win32', arch: 'x64', builtAt: 'fixed' } };
  const locations = [...Object.values(WINDOWS_PACK_MOUNTS).flat(), 'engine/pi', 'harness/pi-runtime/node_modules'];
  for (const dir of locations) {
    await mkdir(path.join(source, dir), { recursive: true });
    await writeFile(path.join(source, dir, dir === 'engine/pi' ? 'rubato-pi-stage.json' : 'fixture'), '{}');
  }
  await writeFile(path.join(source, 'bundle.json'), JSON.stringify(options.manifestMeta));
  const { manifest } = await packWindowsBundleV2(source, options);
  assert.deepEqual(await readBundleArchiveManifest(outputDir), manifest);
  assert.equal(manifest.fileCount, locations.length + 1);
  assert.deepEqual(manifest.packs.map(p => p.fileCount), [5, 1, 2, 3]);
  for (const pack of manifest.packs) {
    assert.equal(pack.file, windowsPackFile(pack.kind));
    const dest = path.join(root, 'result');
    const extracted = await extractBundleArchive(path.join(outputDir, pack.file), dest, { expectedSha256: pack.sha256, packKind: pack.kind });
    assert.equal(extracted.filesExtracted, pack.fileCount);
    for (const point of pack.mountPoints) assert.equal(await readFile(path.join(dest, point, 'fixture'), 'utf8'), '{}');
  }
  for (const change of [m => m.packs.reverse(), m => m.packs[0].mountPoints.push('../evil'), m => m.packs[1].file = '../pack',
    m => m.packs[2].sha256 = '0'.repeat(64), m => m.packs[3].archiveBytes++, m => m.nodeAbi = 'bogus']) {
    const changed = structuredClone(manifest);
    change(changed);
    assert.ok(validateBundleArchiveManifest(changed).length);
  }
  if (process.platform !== 'win32') {
    await symlink('engine', path.join(source, 'alias'));
    await assert.rejects(packWindowsBundleV2(source, options), /Links not allowed/);
  }
});
