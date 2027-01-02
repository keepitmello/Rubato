// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off -- A plain vitest file for a plain Electron-side helper.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  BUNDLE_DIR_ENV,
  generationDigest, generationReady, prestageRubatoBundleV2, WINDOWS_PACK_MOUNTS, type WindowsPack,
  BundleArchiveError,
  extractTar,
  donorIdentityMatches, unpackBudget,
  FILE_INDEX,
  verifyUnpackedStageIntegrity,
  isReadyBundleDir,
  planArchivedBundle,
  prepareArchivedBundle,
  READY_MARKER,
  runtimeBaseDir,
  safeEntryPath,
  STALE_LOCK_MS,
  unpackArchivedBundle,
  type ArchivedBundlePlan,
  type FileDigestMeta,
  type UnpackProgress,
  type UnpackUi,
} from "./RubatoBundleUnpack.ts";


interface Entry { name: string; type?: "0" | "5" | "2" | "1"; data?: Buffer | string; mode?: number; link?: string; rawName?: boolean }

function header(name: string, type: string, size: number, mode: number, link = ""): Buffer {
  const block = Buffer.alloc(512);
  block.write(name.slice(0, 100), 0, "utf8");
  block.write(`${mode.toString(8).padStart(7, "0")}\0`, 100, "latin1");
  block.write("0000000\0", 108, "latin1");
  block.write("0000000\0", 116, "latin1");
  block.write(`${size.toString(8).padStart(11, "0")}\0`, 124, "latin1");
  block.write(`${Math.floor(Date.now() / 1000).toString(8).padStart(11, "0")}\0`, 136, "latin1");
  block.write("        ", 148, "latin1");
  block.write(type, 156, "latin1");
  block.write(link.slice(0, 100), 157, "utf8");
  block.write("ustar\0", 257, "latin1");
  block.write("00", 263, "latin1");
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "latin1");
  return block;
}
const pad = (buffer: Buffer) => Buffer.concat([buffer, Buffer.alloc((512 - (buffer.length % 512)) % 512)]);
function paxRecord(key: string, value: string): string {
  const body = ` ${key}=${value}\n`;
  let length = Buffer.byteLength(body) + 1;
  while (String(length).length + Buffer.byteLength(body) !== length) length = String(length).length + Buffer.byteLength(body);
  return `${length}${body}`;
}
export function tarOf(entries: Entry[]): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const type = entry.type ?? "0";
    const data = Buffer.from(entry.data ?? "");
    const size = type === "0" ? data.length : 0;
    const needsPax = !entry.rawName && (Buffer.byteLength(entry.name) > 100 || /[^\x20-\x7e]/.test(entry.name) || (entry.link?.length ?? 0) > 100);
    if (needsPax) {
      const records = Buffer.from(paxRecord("path", entry.name) + (entry.link ? paxRecord("linkpath", entry.link) : ""));
      blocks.push(header("PaxHeader", "x", records.length, 0o644), pad(records));
    }
    blocks.push(header(needsPax ? entry.name.slice(-90).replace(/[^\x20-\x7e]/g, "_") : entry.name, type, size, entry.mode ?? (type === "5" ? 0o755 : 0o644), entry.link ?? ""));
    if (size) blocks.push(pad(data));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}


const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) NodeFS.rmSync(root, { recursive: true, force: true }); });

const LONG_DIR = Array.from({ length: 14 }, (_, i) => `node_modules-${i}-${"x".repeat(12)}`).join("/");
const BIG = Buffer.alloc(1_600_000, 7);
const DEFAULT_ENTRIES: Entry[] = [
  { name: "bundle.json", data: JSON.stringify({ version: "0.1.44", commit: "c0ffee" }) },
  { name: "harness/", type: "5" },
  { name: "harness/rubato-pi/src/runtime-paths.mjs", data: "export const x = 1;\n" },
  { name: "harness/scripts/run.sh", data: "#!/bin/sh\necho hi\n", mode: 0o755 },
  { name: "harness/empty.txt", data: "" },
  { name: `${LONG_DIR}/deep/file-with-a-rather-long-name.js`, data: "deep\n" },
  { name: "harness/skills/한글-스킬/SKILL.md", data: "한글\n" },
  { name: "engine/pi/big.bin", data: BIG },
  { name: "engine/pi/link-to-runtime-paths.mjs", type: "2", link: "../../harness/rubato-pi/src/runtime-paths.mjs" },
];

function fixture(entries: Entry[] = DEFAULT_ENTRIES, options: { corruptSha?: boolean; raw?: Buffer } = {}) {
  const root = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rb-unpack-")));
  roots.push(root);
  const resources = NodePath.join(root, "resources");
  NodeFS.mkdirSync(resources, { recursive: true });
  const archive = options.raw ?? NodeZlib.zstdCompressSync(tarOf(entries));
  NodeFS.writeFileSync(NodePath.join(resources, "rubato-bundle.tar.zst"), archive);
  const sha256 = options.corruptSha ? "0".repeat(64) : NodeCrypto.createHash("sha256").update(archive).digest("hex");
  // As packaging counts: regular files and symlinks (bundle-archive.mjs fileCount).
  const files = entries.filter((entry) => ["0", "2"].includes(entry.type ?? "0")).length;
  NodeFS.writeFileSync(NodePath.join(resources, "rubato-bundle.json"), JSON.stringify({
    schema: 1, archive: "rubato-bundle.tar.zst", version: "0.1.44", commit: "c0ffee", sha256, fileCount: files, unpackedBytes: 2_000_000,
  }));
  const env: NodeJS.ProcessEnv = { LOCALAPPDATA: NodePath.join(root, "AppData", "Local") };
  const plan = () => planArchivedBundle({ env, resourcesPath: resources });
  const unpackPlan = () => {
    const value = plan();
    if (value.kind !== "unpack") throw new Error(`expected an unpack plan, got ${value.kind}`);
    return value;
  };
  const base = runtimeBaseDir(env);
  const target = NodePath.join(base, sha256.slice(0, 12));
  return { root, resources, env, sha256, plan, unpackPlan, base, target };
}

const leftovers = (base: string) => (NodeFS.existsSync(base) ? NodeFS.readdirSync(base).filter((name) => name.startsWith(".")) : []);


describe("planArchivedBundle", () => {
  it("leaves macOS / legacy builds, a pinned RUBATO_BUNDLE_DIR and a checkout alone", () => {
    const f = fixture();
    NodeFS.mkdirSync(NodePath.join(f.resources, "rubato"));
    NodeFS.writeFileSync(NodePath.join(f.resources, "rubato", "bundle.json"), "{}");
    expect(planArchivedBundle({ env: f.env, resourcesPath: f.resources }).kind).toBe("none");
    NodeFS.rmSync(NodePath.join(f.resources, "rubato"), { recursive: true });
    expect(planArchivedBundle({ env: { ...f.env, [BUNDLE_DIR_ENV]: "/pinned" }, resourcesPath: f.resources }).kind).toBe("none");
    expect(planArchivedBundle({ env: f.env, resourcesPath: undefined }).kind).toBe("none");
    expect(planArchivedBundle({ env: f.env, resourcesPath: NodePath.join(f.root, "elsewhere") }).kind).toBe("none");
    expect(f.plan().kind).toBe("unpack");
  });

  it("puts the runtime in LOCALAPPDATA\\Rubato\\rt\\<12 chars of the hash>", () => {
    const f = fixture();
    expect(f.unpackPlan().bundleDir).toBe(NodePath.join(f.root, "AppData", "Local", "Rubato", "rt", f.sha256.slice(0, 12)));
    expect(runtimeBaseDir({}, "/home/u")).toBe(NodePath.join("/home/u", "AppData", "Local", "Rubato", "rt"));
  });

  it("normalizes uppercase stage digests but rejects non-hex digits", () => {
    const f = fixture();
    const file = NodePath.join(f.resources, "rubato-bundle.json");
    const base = JSON.parse(NodeFS.readFileSync(file, "utf8"));
    NodeFS.writeFileSync(file, JSON.stringify({ ...base, stageSha256: "Ab".repeat(32) }));
    expect(f.unpackPlan().manifest.stageSha256).toBe("ab".repeat(32));
    NodeFS.writeFileSync(file, JSON.stringify({ ...base, stageSha256: "zz".repeat(32) }));
    expect(() => f.plan()).toThrow(BundleArchiveError);
  });

  it("refuses a manifest that names a path instead of a file", () => {
    const f = fixture();
    NodeFS.writeFileSync(NodePath.join(f.resources, "rubato-bundle.json"), JSON.stringify({ schema: 1, archive: "../x.tar.zst", version: "1", commit: "c", sha256: "a".repeat(64) }));
    expect(() => f.plan()).toThrow(BundleArchiveError);
  });
});

describe("unpackArchivedBundle", () => {
  it("unpacks every entry, marks the folder ready and leaves nothing else behind", async () => {
    const f = fixture();
    const progress: UnpackProgress[] = [];
    const dir = await unpackArchivedBundle(f.unpackPlan(), { onProgress: (value) => progress.push(value), deps: { progressEveryMs: 0 } });
    expect(dir).toBe(f.target);
    expect(JSON.parse(NodeFS.readFileSync(NodePath.join(dir, "bundle.json"), "utf8")).version).toBe("0.1.44");
    expect(NodeFS.readFileSync(NodePath.join(dir, "harness", "rubato-pi", "src", "runtime-paths.mjs"), "utf8")).toBe("export const x = 1;\n");
    expect(NodeFS.readFileSync(NodePath.join(dir, ...LONG_DIR.split("/"), "deep", "file-with-a-rather-long-name.js"), "utf8")).toBe("deep\n");
    expect(NodePath.join(dir, ...LONG_DIR.split("/"), "deep", "file-with-a-rather-long-name.js").length).toBeGreaterThan(260);
    expect(NodeFS.readFileSync(NodePath.join(dir, "harness", "skills", "한글-스킬", "SKILL.md"), "utf8")).toBe("한글\n");
    expect(NodeFS.statSync(NodePath.join(dir, "harness", "empty.txt")).size).toBe(0);
    expect(NodeFS.readFileSync(NodePath.join(dir, "engine", "pi", "big.bin")).equals(BIG)).toBe(true);
    expect(NodeFS.readFileSync(NodePath.join(dir, "engine", "pi", "link-to-runtime-paths.mjs"), "utf8")).toBe("export const x = 1;\n");
    if (process.platform !== "win32") expect(NodeFS.statSync(NodePath.join(dir, "harness", "scripts", "run.sh")).mode & 0o111).not.toBe(0);
    const marker = JSON.parse(NodeFS.readFileSync(NodePath.join(dir, READY_MARKER), "utf8"));
    expect(marker).toMatchObject({ schema: 1, sha256: f.sha256, version: "0.1.44" });
    expect(isReadyBundleDir(dir, f.sha256)).toBe(true);
    expect(leftovers(f.base)).toEqual([]);
    expect(progress[0]).toMatchObject({ phase: "extracting", files: 0, totalFiles: 8 });
    expect(progress.at(-1)).toMatchObject({ phase: "finishing", files: 8, fraction: 1 });
    // The next launch takes the fast path.
    expect(f.plan()).toEqual({ kind: "ready", manifest: expect.anything(), bundleDir: f.target });
  });

  it("refuses an archive whose SHA-256 does not match, and leaves no runtime, staging or lock", async () => {
    const f = fixture(DEFAULT_ENTRIES, { corruptSha: true });
    await expect(unpackArchivedBundle(f.unpackPlan())).rejects.toMatchObject({ kind: "corrupt" });
    expect(NodeFS.existsSync(f.target)).toBe(false);
    expect(leftovers(f.base)).toEqual([]);
  });

  it("refuses damaged compressed data", async () => {
    const good = NodeZlib.zstdCompressSync(tarOf(DEFAULT_ENTRIES));
    const damaged = Buffer.from(good);
    for (let i = 40; i < damaged.length; i += 97) damaged[i] = (damaged[i] ?? 0) ^ 0xff;
    const f = fixture(DEFAULT_ENTRIES, { raw: damaged });
    await expect(unpackArchivedBundle(f.unpackPlan())).rejects.toMatchObject({ kind: "corrupt" });
    expect(NodeFS.existsSync(f.target)).toBe(false);
    expect(leftovers(f.base)).toEqual([]);
  });

  it("refuses an archive without bundle.json at its root", async () => {
    const f = fixture([{ name: "harness/x.js", data: "1" }]);
    await expect(unpackArchivedBundle(f.unpackPlan())).rejects.toThrow(/bundle\.json/);
    expect(NodeFS.existsSync(f.target)).toBe(false);
  });

  it.each([
    ["a parent path", { name: "../escaped.txt", data: "x", rawName: true }],
    ["a nested parent path", { name: "harness/../../escaped.txt", data: "x", rawName: true }],
    ["an absolute path", { name: "/tmp/escaped.txt", data: "x", rawName: true }],
    ["a drive letter", { name: "C:/escaped.txt", data: "x", rawName: true }],
    ["a backslash", { name: "harness\\..\\..\\escaped.txt", data: "x", rawName: true }],
    ["an NTFS stream", { name: "bundle.json:evil", data: "x", rawName: true }],
    ["a symlink out of the bundle", { name: "harness/out", type: "2", link: "../../../escaped" }],
    ["an absolute symlink", { name: "harness/out", type: "2", link: "/etc/passwd" }],
    ["a hard link out of the bundle", { name: "harness/out", type: "1", link: "../escaped" }],
  ] as Array<[string, Entry]>)("refuses %s", async (_label, entry) => {
    const f = fixture([DEFAULT_ENTRIES[0]!, entry]);
    await expect(unpackArchivedBundle(f.unpackPlan())).rejects.toMatchObject({ kind: "corrupt" });
    expect(NodeFS.existsSync(f.target)).toBe(false);
    expect(NodeFS.existsSync(NodePath.join(f.root, "escaped.txt"))).toBe(false);
    expect(NodeFS.existsSync(NodePath.join(f.base, "escaped.txt"))).toBe(false);
    expect(leftovers(f.base)).toEqual([]);
  });

  it("finishes after a power cut: stale staging and a target without its marker are replaced", async () => {
    const f = fixture();
    const hash = f.sha256.slice(0, 12);
    NodeFS.mkdirSync(NodePath.join(f.base, `.staging-${hash}-424242`, "harness"), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(f.base, `.staging-${hash}-424242`, "harness", "half.js"), "half");
    NodeFS.mkdirSync(f.target, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(f.target, "bundle.json"), "{\"stale\":true}");
    NodeFS.writeFileSync(NodePath.join(f.base, `.extract-${hash}.lock`), JSON.stringify({ pid: 424242, startedAt: Date.now() }));
    const plan = f.unpackPlan();
    const dir = await unpackArchivedBundle(plan, { deps: { isAlive: () => false } });
    expect(isReadyBundleDir(dir, f.sha256)).toBe(true);
    expect(JSON.parse(NodeFS.readFileSync(NodePath.join(dir, "bundle.json"), "utf8")).version).toBe("0.1.44");
    expect(leftovers(f.base)).toEqual([]);
  });

  it("lets one process unpack while another waits for its result", async () => {
    const f = fixture();
    const plan = f.unpackPlan();
    const seen: Record<string, string[]> = { a: [], b: [] };
    const deps = (pid: number) => ({ pid, isAlive: () => true, pollMs: 10 });
    const [a, b] = await Promise.all([
      unpackArchivedBundle(plan, { deps: deps(1001), onProgress: (p) => seen.a!.push(p.phase) }),
      unpackArchivedBundle(plan, { deps: deps(1002), onProgress: (p) => seen.b!.push(p.phase) }),
    ]);
    expect(a).toBe(f.target);
    expect(b).toBe(f.target);
    const extracted = [seen.a!, seen.b!].filter((phases) => phases.includes("extracting"));
    const waited = [seen.a!, seen.b!].filter((phases) => phases.includes("waiting") && !phases.includes("extracting"));
    expect(extracted).toHaveLength(1);
    expect(waited).toHaveLength(1);
    expect(leftovers(f.base)).toEqual([]);
  });

  it("does not steal an old lock while the extractor is still alive", async () => {
    const f = fixture();
    const lock = NodePath.join(f.base, `.extract-${f.sha256.slice(0, 12)}.lock`);
    NodeFS.mkdirSync(f.base, { recursive: true });
    NodeFS.writeFileSync(lock, JSON.stringify({ pid: 777, startedAt: Date.now() - STALE_LOCK_MS - 1_000 }));
    let now = Date.now();
    await expect(unpackArchivedBundle(f.unpackPlan(), { deps: {
      isAlive: () => true, now: () => (now += STALE_LOCK_MS + 1),
    } })).rejects.toMatchObject({ kind: "access" });
    expect(NodeFS.existsSync(lock)).toBe(true);
    expect(await unpackArchivedBundle(f.unpackPlan(), { deps: { isAlive: () => false } })).toBe(f.target);
    expect(NodeFS.existsSync(lock)).toBe(false);
  });

  it("retries publication without extracting twice and restores the old directory while waiting", async () => {
    const f = fixture();
    const plan = f.unpackPlan();
    await unpackArchivedBundle(plan);
    let extracts = 0;
    let blocked = true;
    const dir = await unpackArchivedBundle(plan, {
      forceFresh: true,
      onProgress: ({ phase }) => { if (phase === "finishing") extracts++; },
      deps: { rename: async (from, to) => {
        if (blocked && NodePath.basename(from).startsWith(".staging-")) {
          throw Object.assign(new Error("busy"), { code: "EPERM" });
        }
        NodeFS.renameSync(from, to);
      } },
      retryPublish: async () => {
        expect(isReadyBundleDir(f.target, f.sha256)).toBe(true);
        blocked = false;
        return true;
      },
    });
    expect(dir).toBe(f.target);
    expect(extracts).toBe(1);
    expect(blocked).toBe(false);
    expect(leftovers(f.base)).toEqual([]);
  });

  it("reuses unchanged small and large files from an existing ready runtime via hardlinks and survives donor removal", async () => {
    const bigSha = NodeCrypto.createHash("sha256").update(BIG).digest("hex");
    const v1Entries: Entry[] = [
      { name: "bundle.json", data: JSON.stringify({ version: "0.2.5", commit: "aaa111" }) },
      { name: "harness/rubato-pi/src/runtime-paths.mjs", data: "export const x = 1;\n" },
      { name: "engine/pi/big.bin", data: BIG },
    ];
    const f1 = fixture(v1Entries);
    const m1Path = NodePath.join(f1.resources, "rubato-bundle.json");
    const m1 = JSON.parse(NodeFS.readFileSync(m1Path, "utf8"));
    m1.largeFiles = { "engine/pi/big.bin": { size: BIG.length, sha256: bigSha } };
    NodeFS.writeFileSync(m1Path, JSON.stringify(m1));
    const dir1 = await unpackArchivedBundle(f1.unpackPlan());

    // v2 changes bundle.json only; small & large unchanged files should be hardlinked from dir1.
    const v2Resources = NodePath.join(f1.root, "resources-v2");
    NodeFS.mkdirSync(v2Resources, { recursive: true });
    const v2Entries: Entry[] = [
      { name: "bundle.json", data: JSON.stringify({ version: "0.2.6", commit: "bbb222" }) },
      { name: "harness/rubato-pi/src/runtime-paths.mjs", data: "export const x = 1;\n" },
      { name: "engine/pi/big.bin", data: BIG },
    ];
    const archive2 = NodeZlib.zstdCompressSync(tarOf(v2Entries));
    NodeFS.writeFileSync(NodePath.join(v2Resources, "rubato-bundle.tar.zst"), archive2);
    const sha2 = NodeCrypto.createHash("sha256").update(archive2).digest("hex");
    NodeFS.writeFileSync(NodePath.join(v2Resources, "rubato-bundle.json"), JSON.stringify({
      schema: 1,
      archive: "rubato-bundle.tar.zst",
      version: "0.2.6",
      commit: "bbb222",
      sha256: sha2,
      fileCount: 3,
      unpackedBytes: BIG.length + 128,
      largeFiles: { "engine/pi/big.bin": { size: BIG.length, sha256: bigSha } },
    }));
    const plan2 = planArchivedBundle({ env: f1.env, resourcesPath: v2Resources });
    if (plan2.kind !== "unpack") throw new Error(`expected unpack plan, got ${plan2.kind}`);
    const dir2 = await unpackArchivedBundle(plan2);

    const small1 = NodeFS.statSync(NodePath.join(dir1, "harness", "rubato-pi", "src", "runtime-paths.mjs"));
    const small2 = NodeFS.statSync(NodePath.join(dir2, "harness", "rubato-pi", "src", "runtime-paths.mjs"));
    const big1 = NodeFS.statSync(NodePath.join(dir1, "engine", "pi", "big.bin"));
    const big2 = NodeFS.statSync(NodePath.join(dir2, "engine", "pi", "big.bin"));
    const meta1 = NodeFS.statSync(NodePath.join(dir1, "bundle.json"));
    const meta2 = NodeFS.statSync(NodePath.join(dir2, "bundle.json"));

    expect(small2.ino).toBe(small1.ino);
    expect(small2.nlink).toBeGreaterThanOrEqual(2);
    expect(big2.ino).toBe(big1.ino);
    expect(big2.nlink).toBeGreaterThanOrEqual(2);
    expect(meta2.ino).not.toBe(meta1.ino);
    expect(JSON.parse(NodeFS.readFileSync(NodePath.join(dir2, "bundle.json"), "utf8")).version).toBe("0.2.6");

    // Deleting the donor runtime must not affect the new runtime's hardlinked files.
    NodeFS.rmSync(dir1, { recursive: true, force: true });
    expect(NodeFS.readFileSync(NodePath.join(dir2, "harness", "rubato-pi", "src", "runtime-paths.mjs"), "utf8")).toBe("export const x = 1;\n");
    expect(NodeFS.readFileSync(NodePath.join(dir2, "engine", "pi", "big.bin")).equals(BIG)).toBe(true);
  });
});

describe("extractTar", () => {
  it("reads PAX long names, GNU long names and ustar prefixes", async () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rb-tar-"));
    roots.push(root);
    const gnu = Buffer.from(`${"g".repeat(150)}/gnu.txt\0`);
    const prefixed = header("prefixed.txt", "0", 3, 0o644);
    prefixed.write("some/prefix/dir", 345, "utf8");
    prefixed.write("        ", 148, "latin1");
    let sum = 0;
    for (const byte of prefixed) sum += byte;
    prefixed.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "latin1");
    const tar = Buffer.concat([
      tarOf([{ name: `${"p".repeat(120)}/pax.txt`, data: "pax" }]).subarray(0, -1024),
      header("././@LongLink", "L", gnu.length, 0o644), pad(gnu), header("ignored", "0", 3, 0o644), pad(Buffer.from("gnu")),
      prefixed, pad(Buffer.from("pre")),
      Buffer.alloc(1024),
    ]);
    async function* chunks() { for (let i = 0; i < tar.length; i += 333) yield tar.subarray(i, i + 333); }
    const stats = await extractTar(chunks(), root);
    expect(stats.files).toBe(3);
    expect(NodeFS.readFileSync(NodePath.join(root, "p".repeat(120), "pax.txt"), "utf8")).toBe("pax");
    expect(NodeFS.readFileSync(NodePath.join(root, "g".repeat(150), "gnu.txt"), "utf8")).toBe("gnu");
    expect(NodeFS.readFileSync(NodePath.join(root, "some", "prefix", "dir", "prefixed.txt"), "utf8")).toBe("pre");
  });

  it("normalises safe names and rejects the rest", () => {
    expect(safeEntryPath("./harness/x.js")).toBe("harness/x.js");
    expect(safeEntryPath("harness/dir/")).toBe("harness/dir");
    for (const bad of ["../x", "a/../../x", "/x", "C:/x", "c:x", "a\\b", "a//b", "a/./b", "a:b", "a\0b"]) {
      expect(() => safeEntryPath(bad), bad).toThrow(BundleArchiveError);
    }
  });
});

describe("prepareArchivedBundle", () => {
  const recordingUi = (choices: Array<"retry" | "close">) => {
    const calls: string[] = [];
    const ui: UnpackUi = {
      progress: (p) => { if (!calls.includes(`progress:${p.phase}`)) calls.push(`progress:${p.phase}`); },
      fail: async (error) => { calls.push(`fail:${error.kind}`); return choices.shift() ?? "close"; },
      done: () => { calls.push("done"); },
    };
    return { ui, calls };
  };

  it("unpacks once with the window, then finds the runtime ready without one", async () => {
    const f = fixture();
    const { ui, calls } = recordingUi([]);
    let created = 0;
    const first = await prepareArchivedBundle({ env: f.env, resourcesPath: f.resources, createUi: () => { created += 1; return ui; } });
    expect(first).toEqual({ status: "ready", bundleDir: f.target, unpacked: true });
    expect(f.env[BUNDLE_DIR_ENV]).toBe(f.target);
    expect(calls).toContain("done");
    expect(created).toBe(1);
    const env = { ...f.env };
    delete env[BUNDLE_DIR_ENV];
    const second = await prepareArchivedBundle({ env, resourcesPath: f.resources, createUi: () => { created += 1; return ui; } });
    expect(second).toEqual({ status: "ready", bundleDir: f.target, unpacked: false });
    expect(env[BUNDLE_DIR_ENV]).toBe(f.target);
    expect(created).toBe(1);
  });

  it("does nothing for a build without an archive", async () => {
    const env: NodeJS.ProcessEnv = {};
    expect(await prepareArchivedBundle({ env, resourcesPath: undefined, createUi: () => { throw new Error("no window"); } })).toEqual({ status: "none" });
    expect(env[BUNDLE_DIR_ENV]).toBeUndefined();
  });

  it("lets the window go when a retry finds nothing left to unpack", async () => {
    const f = fixture();
    NodeFS.writeFileSync(NodePath.join(f.resources, "rubato-bundle.json"), "{ not json");
    const calls: string[] = [];
    const ui: UnpackUi = {
      progress: () => {},
      // The person fixes the install (here: a legacy layout appears) and tries again.
      fail: async () => {
        calls.push("fail");
        NodeFS.rmSync(NodePath.join(f.resources, "rubato-bundle.json"));
        return "retry";
      },
      done: () => { calls.push("done"); },
    };
    expect(await prepareArchivedBundle({ env: f.env, resourcesPath: f.resources, createUi: () => ui })).toEqual({ status: "none" });
    expect(calls).toEqual(["fail", "done"]);
  });

  it("shows a failure, retries on Try again, and reports Close", async () => {
    const f = fixture();
    const { ui, calls } = recordingUi(["retry"]);
    let attempts = 0;
    const unpack = async (plan: Extract<ArchivedBundlePlan, { kind: "unpack" }>, options?: Parameters<typeof unpackArchivedBundle>[1]) => {
      attempts += 1;
      if (attempts === 1) throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
      return unpackArchivedBundle(plan, options);
    };
    expect(await prepareArchivedBundle({ env: f.env, resourcesPath: f.resources, createUi: () => ui, unpack })).toMatchObject({ status: "ready" });
    expect(calls).toEqual(expect.arrayContaining(["fail:disk-full", "done"]));
    expect(attempts).toBe(2);

    const g = fixture(DEFAULT_ENTRIES, { corruptSha: true });
    const closing = recordingUi(["close"]);
    expect(await prepareArchivedBundle({ env: g.env, resourcesPath: g.resources, createUi: () => closing.ui })).toEqual({ status: "closed" });
    expect(closing.calls).toContain("fail:corrupt");
    expect(g.env[BUNDLE_DIR_ENV]).toBeUndefined();
  });
});

const worker = "engine/pi/rubato-features/media-tools/src/research/cua-worker-run.mjs";
function sealedEntries(): Entry[] {
  const digest = (data: string) => NodeCrypto.createHash("sha256").update(data).digest("hex");
  const files = ["dist/main.js", "dist/main.d.ts", "dist/core/agent-session-services.js", "dist/core/agent-session-services.d.ts"]
    .map((hook) => ({ path: `node_modules/@earendil-works/pi-coding-agent/${hook}`, patches: [`runtime-factories/${hook}`], after: digest("hook") }));
  const receipt = {
    files, packageSha256: digest("{}"), lockSha256: digest("{}"), binShims: [],
    addedFiles: [{ path: worker.slice("engine/pi/".length), sha256: digest("good") }, { path: "native.node", sha256: digest("unsigned") }],
  };
  return [
    { name: "bundle.json", data: "{}" }, { name: "engine/pi/rubato-pi-stage.json", data: JSON.stringify(receipt) },
    { name: "engine/pi/package.json", data: "{}" }, { name: "engine/pi/package-lock.json", data: "{}" },
    ...files.map(({ path }) => ({ name: `engine/pi/${path}`, data: "hook" })),
    { name: worker, data: "good" }, { name: "engine/pi/native.node", data: "signed" },
  ];
}

describe("sealed runtime recovery", () => {
  it("streams large files from the archive when a same-size legacy donor disagrees", async () => {
    const name = "engine/pi/big.bin";
    const f = fixture([{ name: "bundle.json", data: "{}" }, { name, data: BIG }]);
    const plan = f.unpackPlan();
    const donor = NodePath.join(f.base, "aaaaaaaaaaaa");
    const meta = { size: BIG.length, sha256: NodeCrypto.createHash("sha256").update(BIG).digest("hex") };
    NodeFS.mkdirSync(NodePath.join(donor, "engine/pi"), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(donor, name), Buffer.alloc(BIG.length));
    NodeFS.writeFileSync(NodePath.join(donor, READY_MARKER), "{}");
    NodeFS.writeFileSync(NodePath.join(donor, FILE_INDEX), JSON.stringify({ schema: 1, files: { [name]: meta } }));
    if (plan.manifest.schema !== 1) throw new Error("Expected v1 fixture");
    await unpackArchivedBundle({ ...plan, manifest: { ...plan.manifest, largeFiles: { [name]: meta } } });
    expect(NodeFS.readFileSync(NodePath.join(f.target, name)).equals(BIG)).toBe(true);
    expect(JSON.parse(NodeFS.readFileSync(NodePath.join(f.target, READY_MARKER), "utf8")).donorRehashBytes).toBe(BIG.length);
    expect(JSON.parse(NodeFS.readFileSync(NodePath.join(f.target, READY_MARKER), "utf8")).hardlinked).toBe(0);
  });

  it.each(["legacy", "matching timestamps"])('does not propagate corruption from a %s donor', async (mode) => {
    const f = fixture(sealedEntries());
    const plan = f.unpackPlan();
    await unpackArchivedBundle(plan);
    const donor = NodePath.join(f.base, "aaaaaaaaaaaa");
    NodeFS.renameSync(f.target, donor);
    const file = NodePath.join(donor, worker);
    const indexPath = NodePath.join(donor, FILE_INDEX);
    const index = JSON.parse(NodeFS.readFileSync(indexPath, "utf8"));
    NodeFS.writeFileSync(file, "oops");
    if (mode === "legacy") {
      for (const meta of Object.values(index.files) as Array<Record<string, unknown>>) {
        delete meta.mtimeMs;
        delete meta.ctimeMs;
      }
    } else {
      // Simulate a filesystem reporting unchanged timestamps despite a same-size overwrite.
      const { mtimeMs, ctimeMs } = NodeFS.statSync(file);
      Object.assign(index.files[worker], { mtimeMs, ctimeMs });
    }
    NodeFS.writeFileSync(indexPath, JSON.stringify(index));
    let passes = 0;
    await unpackArchivedBundle(plan, { onProgress: ({ phase }) => { if (phase === "finishing") passes++; } });
    expect(passes).toBe(mode === "legacy" ? 1 : 2);
    expect(NodeFS.readFileSync(NodePath.join(f.target, worker), "utf8")).toBe("good");
    expect(NodeFS.readFileSync(file, "utf8")).toBe("oops");
    const marker = JSON.parse(NodeFS.readFileSync(NodePath.join(f.target, READY_MARKER), "utf8"));
    expect(marker.hardlinked).toBe(mode === "legacy" ? sealedEntries().length - 1 : 0);
    await verifyUnpackedStageIntegrity(f.target);
  });

  it.each([worker, "engine/pi/package-lock.json", "engine/pi/native.node", "engine/pi/rubato-pi-stage.json"])("repairs %s on launch", async (name) => {
    const f = fixture(sealedEntries());
    await unpackArchivedBundle(f.unpackPlan());
    const target = NodePath.join(f.target, name);
    if (name === worker || name.endsWith(".node")) NodeFS.writeFileSync(target, name === worker ? "oops" : "");
    else NodeFS.unlinkSync(target);
    const log: string[] = [];
    const result = await prepareArchivedBundle({ env: f.env, resourcesPath: f.resources, log: (line) => log.push(line),
      createUi: () => ({ progress: () => {}, done: () => log.push("done"), fail: async () => "close" }) });
    expect(result).toEqual({ status: "ready", bundleDir: f.target, unpacked: true });
    expect(log[0]).toContain(NodePath.basename(name));
    expect(log).toContain("done");
    await verifyUnpackedStageIntegrity(f.target);
    expect(leftovers(f.base)).toEqual([]);
  });

  it("rejects a replaced stage receipt even when the local index was removed", async () => {
    const f = fixture(sealedEntries());
    await unpackArchivedBundle(f.unpackPlan());
    const receipt = NodePath.join(f.target, "engine/pi/rubato-pi-stage.json");
    const digest = NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(receipt)).digest("hex");
    NodeFS.unlinkSync(NodePath.join(f.target, FILE_INDEX));
    NodeFS.appendFileSync(receipt, " ");
    await expect(verifyUnpackedStageIntegrity(f.target, digest)).rejects.toThrow(/hash mismatch/);
    NodeFS.unlinkSync(receipt);
    await expect(verifyUnpackedStageIntegrity(f.target, digest)).rejects.toThrow(/missing/);
  });

  it("never publishes fresh bytes that disagree with their receipt", async () => {
    const f = fixture(sealedEntries().map((entry) => entry.name === worker ? { ...entry, data: "oops" } : entry));
    await expect(unpackArchivedBundle(f.unpackPlan())).rejects.toMatchObject({ kind: "corrupt", message: expect.stringContaining("hash mismatch") });
    expect(NodeFS.existsSync(f.target)).toBe(false);
  });
});

describe("Windows unpack budget and donor identity", () => {
  it("accepts a retired NTFS sibling, not a changed timestamp, replacement or legacy index", async () => {
    const f = fixture([{ name: "bundle.json", data: "{}" }]);
    const plan = f.unpackPlan();
    await unpackArchivedBundle(plan);
    const donor = NodePath.join(f.base, "aaaaaaaaaaaa");
    NodeFS.renameSync(f.target, donor);
    await unpackArchivedBundle(plan);
    const meta = JSON.parse(NodeFS.readFileSync(NodePath.join(f.target, FILE_INDEX), "utf8")).files["bundle.json"];
    expect(meta.nlink).toBe(2);
    expect(JSON.parse(NodeFS.readFileSync(NodePath.join(f.target, READY_MARKER), "utf8")).donorRehashBytes).toBe(0);
    NodeFS.rmSync(donor, { recursive: true });
    const file = NodePath.join(f.target, "bundle.json");
    const st = NodeFS.statSync(file, { bigint: true });
    const retired = { ...meta, ctimeMs: meta.ctimeMs - 100 };
    expect(donorIdentityMatches(retired, st, "win32")).toBe(true);
    expect(donorIdentityMatches(retired, st, "darwin")).toBe(false);
    for (const change of [{ ino: undefined }, { dev: "0" }, { ino: "1" }, { size: 1 }, { mtimeMs: 1 },
      { birthtimeMs: 1 }, { ctimeMs: meta.ctimeMs + 10000 }, { nlink: 1 }]) {
      expect(donorIdentityMatches({ ...retired, ...change }, st, "win32")).toBe(false);
    }
    NodeFS.writeFileSync(file, "xx");
    NodeFS.renameSync(f.target, donor);
    await unpackArchivedBundle(plan);
    expect(NodeFS.readFileSync(file, "utf8")).toBe("{}");
  });

  it("limits low-spec bursts and yields between them, with deterministic overrides", async () => {
    const low = unpackBudget("win32", {}, 2, 16 * 1024 ** 3);
    expect(low.concurrency).toBe(2);
    expect(unpackBudget("win32", {}, 16, 8 * 1024 ** 3)).toEqual(low);
    expect(unpackBudget("win32", { RUBATO_UNPACK_CONCURRENCY: "0", RUBATO_UNPACK_PACE_MS: "-1" }, 2)).toEqual(low);
    expect(unpackBudget("win32", { RUBATO_UNPACK_CONCURRENCY: "6", RUBATO_UNPACK_PACE_MS: "0" })).toMatchObject({ concurrency: 6, paceMs: 0 });
    const ultraLow = unpackBudget("win32", {}, 2, 4 * 1024 ** 3);
    expect(ultraLow.concurrency).toBe(1);
    expect(ultraLow.paceMs).toBeGreaterThan(low.paceMs);
    expect(ultraLow.burst).toBeLessThan(low.burst);
    const f = fixture([]);
    const pauses: number[] = [];
    const entries = Array.from({ length: low.burst + 1 }, (_, i) => ({ name: `file-${i}`, data: "ok" }));
    let elapsed = 0;
    const result = await extractTar((async function* () { yield tarOf(entries); })(), f.root, {
      concurrency: 1,
      budget: { ...low, now: () => elapsed, pause: async (ms) => { pauses.push(ms); } },
      onEntry: ({ files }) => {
        if (files === low.burst) { expect(pauses).toEqual([]); elapsed = low.sliceMs; }
      },
    });
    expect(pauses).toEqual([low.paceMs]);
    expect(result.files).toBe(entries.length);
  });

  it("verifies multiple batches without spending any write-pacing timer ticks", async () => {
    const entries = sealedEntries();
    const stage = entries.find((entry) => entry.name.endsWith("rubato-pi-stage.json"))!;
    const receipt = JSON.parse(String(stage.data));
    for (let i = 0; i < 40; i++) {
      const path = `module-${i}.js`;
      entries.push({ name: `engine/pi/${path}`, data: "ok" });
      receipt.addedFiles.push({ path, sha256: NodeCrypto.createHash("sha256").update("ok").digest("hex") });
    }
    stage.data = JSON.stringify(receipt);
    const f = fixture(entries);
    await unpackArchivedBundle(f.unpackPlan());
    vi.stubEnv("RUBATO_UNPACK_CONCURRENCY", "2");
    vi.stubEnv("RUBATO_UNPACK_PACE_MS", "71");
    const timer = vi.spyOn(globalThis, "setTimeout");
    try {
      await verifyUnpackedStageIntegrity(f.target);
      expect(timer.mock.calls.some(([, ms]) => ms === 71)).toBe(false);
    } finally { timer.mockRestore(); vi.unstubAllEnvs(); }
  });

  it("paces large writes but never sleeps for directories or small and streaming donor hits", async () => {
    const f = fixture([]);
    const copied = NodePath.join(f.root, "copied");
    NodeFS.mkdirSync(copied);
    const entries: Entry[] = [
      ...Array.from({ length: 64 }, (_, i): Entry => ({ name: `dir-${i}`, type: "5" })),
      ...Array.from({ length: 64 }, (_, i) => ({ name: `item-${i}`, data: "hello" })),
      { name: "large", data: Buffer.alloc(3 * 1024 * 1024) },
    ];
    const source = async function* () { yield tarOf(entries); };
    const low = unpackBudget("win32", {}, 2);
    let elapsed = 0;
    const pauses: number[] = [];
    const budget = { ...low, now: () => (elapsed += low.sliceMs), pause: async (ms: number) => { pauses.push(ms); } };
    const files: Record<string, FileDigestMeta> = {};
    await extractTar(source(), f.resources, { budget, concurrency: 1, onFileDigest: (name, meta) => { files[name] = meta; } });
    expect(pauses).toEqual(Array(64 / low.burst + 1).fill(low.paceMs));
    pauses.length = 0;
    const result = await extractTar(source(), copied, { budget, donor: { dir: f.resources, files }, largeFileDigests: files });
    expect(result.hardlinked).toBe(65);
    expect(pauses).toEqual([]);
  });
});

describe("immutable Windows runtime packs", () => {
  function splitFixture() {
    const f = fixture([]);
    const identity = { version: "1.0.0", commit: "fixture", platform: "win32", arch: "x64" } as const;
    const entries = sealedEntries().map(entry => entry.name === "bundle.json" ? { ...entry, data: JSON.stringify(identity) } :
      entry.name === "engine/pi/native.node" ? { ...entry, data: "unsigned" } : entry);
    const hash = (value: Buffer | string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
    const packs = (Object.keys(WINDOWS_PACK_MOUNTS) as WindowsPack["kind"][]).map(kind => {
      const list = entries.filter(e => (e.name.startsWith("engine/pi/node_modules/") ? "engine-deps" : "app") === kind);
      if (!list.length) list.push({ name: `${WINDOWS_PACK_MOUNTS[kind][0]}/test.js`, data: "test" });
      const file = `rubato-${kind}.tar.zst`;
      const bytes = NodeZlib.zstdCompressSync(tarOf(list));
      NodeFS.writeFileSync(NodePath.join(f.resources, file), bytes);
      return { kind, file, sha256: hash(bytes), archiveBytes: bytes.length, fileCount: list.length,
        unpackedBytes: list.reduce((sum, e) => sum + Buffer.byteLength(e.data!), 0), mountPoints: WINDOWS_PACK_MOUNTS[kind] };
    });
    const total = (key: "archiveBytes" | "fileCount" | "unpackedBytes") => packs.reduce((n, p) => n + p[key], 0);
    const m = { schema: 2 as const, ...identity, nodeAbi: process.versions.modules, packs, archiveBytes: total("archiveBytes"),
      fileCount: total("fileCount"), unpackedBytes: total("unpackedBytes"),
      stageSha256: hash(entries.find(e => e.name.endsWith("rubato-pi-stage.json"))!.data!) };
    const sha256 = generationDigest(m);
    NodeFS.writeFileSync(NodePath.join(f.resources, "rubato-bundle.json"), JSON.stringify({ ...m, sha256 }));
    return { ...f, packs, sha256, stage: () => prestageRubatoBundleV2(f.resources, { env: f.env, log: vi.fn() }) };
  }

  it("falls back to fully verified loose files after a partial mount failure", async () => {
    const f = splitFixture();
    const original = NodeFS.promises.symlink;
    const mount = vi.spyOn(NodeFS.promises, "symlink").mockImplementationOnce(original)
      .mockRejectedValueOnce(Object.assign(new Error("not supported"), { code: "EPERM" }));
    syncBuiltinESMExports();
    try {
      const dir = await f.stage();
      expect(mount).toHaveBeenCalledTimes(2);
      expect(await generationReady(dir, f.sha256)).toBe(true);
      for (const p of f.packs) for (const root of p.mountPoints) {
        expect(NodeFS.lstatSync(NodePath.join(dir, root)).isSymbolicLink()).toBe(false);
      }
    } finally { mount.mockRestore(); syncBuiltinESMExports(); }
  });

  it("serializes two concurrent publishers and never publishes corrupt pack bytes", async () => {
    const f = splitFixture();
    const app = NodePath.join(f.resources, f.packs.find(p => p.kind === "app")!.file);
    const bytes = NodeFS.readFileSync(app);
    NodeFS.writeFileSync(app, bytes.subarray(1));
    await expect(f.stage()).rejects.toThrow(/size mismatch/);
    expect(f.plan().kind).toBe("unpack");
    NodeFS.writeFileSync(app, bytes);
    const [a, b] = await Promise.all([f.stage(), f.stage()]);
    expect(a).toBe(b);
    expect(f.plan().kind).toBe("ready");
    expect(await generationReady(a, f.sha256)).toBe(true);
  });

  it("rejects a tar symlink even if it points inside an approved pack", async () => {
    const f = splitFixture();
    async function* link() { yield tarOf([{ name: "node_modules/a", type: "2", link: "b" }]); }
    await expect(extractTar(link(), f.root, { packKind: "deps" })).rejects.toThrow(/Invalid entry/);
  });
});
