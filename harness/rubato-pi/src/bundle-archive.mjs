// Zero-dependency deterministic POSIX/PAX tar + zstd archive module for Windows
// Rubato desktop runtime bundles (Node 24+ built-in node:zlib zstd).
//
// Legacy layout (v2 uses four independently committed packs):
//   resources/rubato-bundle.tar.zst  (zstd-compressed POSIX ustar + PAX tar)
//   resources/rubato-bundle.json     (manifest with schema, metadata, sha256, counts)

import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { chmod, lstat, mkdir, open, readdir, readFile, readlink, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { constants as zlibConstants, createZstdCompress, createZstdDecompress } from "node:zlib";

export const BUNDLE_ARCHIVE_FILENAME = "rubato-bundle.tar.zst";
export const BUNDLE_ARCHIVE_MANIFEST = "rubato-bundle.json";
export const BUNDLE_ARCHIVE_SCHEMA = 1;

export const WINDOWS_PACK_MOUNTS = Object.freeze({
  deps: ["node_modules", "harness/pi-server/node_modules", "harness/companion/call-agent/node_modules",
    "packages/rubato-config-core/node_modules", "harness/companion/call-agent/vendor"],
  "engine-deps": ["engine/pi/node_modules"],
  assets: ["harness/skills", "harness/prompts"],
  app: [],
});
export const windowsPackFile = kind => `rubato-${kind}.tar.zst`;

function packForPath(relative) {
  for (const [kind, roots] of Object.entries(WINDOWS_PACK_MOUNTS)) {
    if (roots.some(root => relative === root || relative.startsWith(`${root}/`))) return kind;
  }
  return "app";
}

// Keep the tuple ordered and independent of JSON key order. The compressed
// digest binds each path and its bytes; mount points are fixed by the schema.
export function generationDigest(m) {
  return createHash("sha256").update(JSON.stringify([2, m.platform, m.arch, m.nodeAbi, m.version, m.commit,
    m.stageSha256, m.packs.map(p => [p.kind, p.sha256, p.archiveBytes, p.fileCount, p.unpackedBytes])])).digest("hex");
}

function validatePackLayout(m) {
  const kinds = Object.keys(WINDOWS_PACK_MOUNTS);
  const counts = ["archiveBytes", "fileCount", "unpackedBytes"];
  if (m.platform !== "win32" || m.arch !== "x64" || !/^[0-9]+$/.test(m.nodeAbi) || typeof m.nodeAbi !== "string" ||
      !SHA256_HEX_RE.test(m.stageSha256) || !Array.isArray(m.packs) || m.packs.length !== kinds.length ||
      kinds.some((kind, i) => {
        const pack = m.packs[i];
        return pack?.kind !== kind || pack.file !== windowsPackFile(kind) || !/^[a-f0-9]{64}$/.test(pack.sha256) ||
          JSON.stringify(pack.mountPoints) !== JSON.stringify(WINDOWS_PACK_MOUNTS[kind]) ||
          counts.some(key => !Number.isSafeInteger(pack[key]) || pack[key] < 0);
      }) || counts.some(key => m[key] !== m.packs.reduce((n, pack) => n + pack[key], 0)) || m.sha256 !== generationDigest(m)) {
    return ["Invalid Windows v2 pack manifest, mount layout or generation digest"];
  }
  return [];
}

const TAR_BLOCK_SIZE = 512;
const ZERO_BLOCK = Buffer.alloc(TAR_BLOCK_SIZE);
const END_OF_ARCHIVE_BLOCKS = Buffer.alloc(TAR_BLOCK_SIZE * 2);
const MAX_USTAR_NAME_BYTES = 100;
const MAX_OCTAL_SIZE = 0o77777777777; // 8 GiB - 1
const SMALL_FILE_THRESHOLD = 512 * 1024;
const LARGE_FILE_MANIFEST_THRESHOLD = 1024 * 1024;
const MAX_INFLIGHT_BYTES = 32 * 1024 * 1024;
const DEFAULT_ZSTD_LEVEL = 6;
const DEFAULT_EXTRACT_CONCURRENCY = 32;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

function isAscii(str) {
  for (let i = 0; i < str.length; i++) {
    if (str.charCodeAt(i) > 0x7f) return false;
  }
  return true;
}

function writeOctal(buf, offset, length, value) {
  const digits = length - 1;
  const encoded = Math.max(0, Math.floor(value)).toString(8);
  if (encoded.length > digits) {
    throw new Error(`Value ${value} overflows ${digits}-digit octal tar header field`);
  }
  buf.write(encoded.padStart(digits, "0"), offset, digits, "ascii");
  buf[offset + digits] = 0;
}

function writeBase256OrOctal(buf, offset, length, value) {
  if (value <= MAX_OCTAL_SIZE) {
    writeOctal(buf, offset, length, value);
    return;
  }
  // POSIX/GNU base-256 big-endian encoding for sizes >= 8 GiB
  let v = BigInt(value);
  buf[offset] = 0x80;
  for (let i = length - 1; i > 0; i--) {
    buf[offset + i] = Number(v & 0xffn);
    v >>= 8n;
  }
}

function encodePaxRecord(key, value) {
  const rest = ` ${key}=${value}\n`;
  const restBytes = Buffer.byteLength(rest, "utf8");
  let totalLen = restBytes + String(restBytes).length;
  while (restBytes + String(totalLen).length !== totalLen) {
    totalLen = restBytes + String(totalLen).length;
  }
  return Buffer.from(`${totalLen}${rest}`, "utf8");
}

function parsePaxRecords(buf) {
  const out = {};
  let offset = 0;
  while (offset < buf.length) {
    const spaceIdx = buf.indexOf(0x20, offset);
    if (spaceIdx === -1) {
      throw new Error("Malformed PAX extended header: missing length delimiter");
    }
    const lenStr = buf.subarray(offset, spaceIdx).toString("ascii");
    if (!/^\d+$/.test(lenStr)) {
      throw new Error(`Malformed PAX extended header: invalid record length "${lenStr}"`);
    }
    const recordLen = Number.parseInt(lenStr, 10);
    if (!Number.isSafeInteger(recordLen) || recordLen <= spaceIdx - offset + 2 || offset + recordLen > buf.length) {
      throw new Error(`Malformed PAX extended header: invalid record length "${lenStr}"`);
    }
    const recordEnd = offset + recordLen;
    if (buf[recordEnd - 1] !== 0x0a) {
      throw new Error("Malformed PAX extended header: missing trailing newline");
    }
    const body = buf.subarray(spaceIdx + 1, recordEnd - 1).toString("utf8");
    const eqIdx = body.indexOf("=");
    if (eqIdx === -1) {
      throw new Error("Malformed PAX extended header: missing '=' separator");
    }
    const key = body.slice(0, eqIdx);
    const value = body.slice(eqIdx + 1);
    out[key] = value;
    offset = recordEnd;
  }
  return out;
}

function makeAsciiFallbackName(relPosix, maxBytes = MAX_USTAR_NAME_BYTES) {
  const ascii = relPosix.replace(/[^\x20-\x7e]/g, "_");
  if (ascii.length <= maxBytes) return ascii;
  return ascii.slice(0, maxBytes);
}

function buildUstarHeader({ name, mode, size, typeflag, linkname = "", mtime = 0 }) {
  const header = Buffer.alloc(TAR_BLOCK_SIZE);
  header.write(name, 0, MAX_USTAR_NAME_BYTES, "utf8");
  writeOctal(header, 100, 8, mode & 0o7777);
  writeOctal(header, 108, 8, 0); // uid
  writeOctal(header, 116, 8, 0); // gid
  writeBase256OrOctal(header, 124, 12, size);
  writeOctal(header, 136, 12, mtime);
  header.fill(0x20, 148, 156); // checksum placeholder (8 spaces)
  header[156] = typeflag.charCodeAt(0);
  if (linkname) {
    header.write(linkname, 157, 100, "utf8");
  }
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  writeOctal(header, 329, 8, 0); // devmajor
  writeOctal(header, 337, 8, 0); // devminor

  let sum = 0;
  for (let i = 0; i < TAR_BLOCK_SIZE; i++) {
    sum += header[i];
  }
  const chk = sum.toString(8).padStart(6, "0");
  header.write(chk, 148, 6, "ascii");
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

function readTarString(buf, offset, length) {
  let end = offset;
  const max = offset + length;
  while (end < max && buf[end] !== 0) end++;
  return buf.subarray(offset, end).toString("utf8");
}

function readTarNumber(buf, offset, length) {
  if ((buf[offset] & 0x80) !== 0) {
    // Base-256 encoding (positive)
    let val = BigInt(buf[offset] & 0x7f);
    for (let i = 1; i < length; i++) {
      val = (val << 8n) | BigInt(buf[offset + i]);
    }
    if (val > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error(`Tar header numeric field exceeds safe integer range: ${val}`);
    }
    return Number(val);
  }
  const raw = readTarString(buf, offset, length).trim();
  if (!raw) return 0;
  const parsed = Number.parseInt(raw, 8);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`Invalid octal tar header field: "${raw}"`);
  }
  return parsed;
}

function verifyTarHeaderChecksum(block) {
  const recorded = readTarNumber(block, 148, 8);
  let unsignedSum = 0;
  let signedSum = 0;
  for (let i = 0; i < TAR_BLOCK_SIZE; i++) {
    const b = i >= 148 && i < 156 ? 0x20 : block[i];
    unsignedSum += b;
    signedSum += b < 128 ? b : b - 256;
  }
  if (recorded !== unsignedSum && recorded !== signedSum) {
    throw new Error(`Corrupt tar header checksum (recorded=${recorded}, computed=${unsignedSum})`);
  }
}

function isZeroBlock(block) {
  for (let i = 0; i < block.length; i++) {
    if (block[i] !== 0) return false;
  }
  return true;
}

/**
 * Validate and normalize a tar entry path so it can never escape destDir.
 * Returns `{ relPosix, segments, targetPath }` or `null` for the archive root ("." / "./").
 */
function validateTarEntryPath(rawPath, resolvedDest, isDirectory) {
  if (typeof rawPath !== "string" || rawPath.length === 0) {
    throw new Error("Invalid tar entry: empty path");
  }
  if (rawPath.includes("\0")) {
    throw new Error("Invalid tar entry: path contains NUL byte");
  }
  if (rawPath.includes("\\")) {
    throw new Error(`Invalid tar entry: backslash is not allowed in POSIX tar path ("${rawPath}")`);
  }
  if (rawPath.startsWith("/")) {
    throw new Error(`Unsafe tar entry: absolute path rejected ("${rawPath}")`);
  }
  if (/^[A-Za-z]:/.test(rawPath)) {
    throw new Error(`Unsafe tar entry: Windows drive path rejected ("${rawPath}")`);
  }

  let normalized = rawPath;
  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  while (normalized.endsWith("/")) {
    normalized = normalized.slice(0, -1);
  }
  if (normalized === "" || normalized === ".") {
    if (isDirectory) return null;
    throw new Error(`Unsafe tar entry: root path rejected for non-directory ("${rawPath}")`);
  }

  const segments = normalized.split("/");
  for (const seg of segments) {
    if (seg === "" || seg === "." || seg === "..") {
      throw new Error(`Unsafe tar entry: path traversal or empty segment rejected ("${rawPath}")`);
    }
    if (/^[A-Za-z]:/.test(seg)) {
      throw new Error(`Unsafe tar entry: drive-qualified segment rejected ("${rawPath}")`);
    }
  }

  const targetPath = path.resolve(resolvedDest, ...segments);
  const destPrefix = resolvedDest.endsWith(path.sep) ? resolvedDest : `${resolvedDest}${path.sep}`;
  if (targetPath !== resolvedDest && !targetPath.startsWith(destPrefix)) {
    throw new Error(`Unsafe tar entry: resolved path escapes destination ("${rawPath}")`);
  }

  return { relPosix: segments.join("/"), segments, targetPath };
}

function validateSymlinkTarget(linkTarget, targetPath, resolvedDest, rawEntryPath) {
  if (typeof linkTarget !== "string" || linkTarget.length === 0) {
    throw new Error(`Invalid tar symlink: empty link target for "${rawEntryPath}"`);
  }
  if (linkTarget.includes("\0")) {
    throw new Error(`Invalid tar symlink: NUL byte in link target for "${rawEntryPath}"`);
  }
  if (linkTarget.startsWith("/") || linkTarget.startsWith("\\") || /^[A-Za-z]:/.test(linkTarget)) {
    throw new Error(`Unsafe tar symlink: absolute target rejected ("${rawEntryPath}" -> "${linkTarget}")`);
  }
  const posixLink = linkTarget.replace(/\\/g, "/");
  const resolvedLink = path.resolve(path.dirname(targetPath), ...posixLink.split("/"));
  const destPrefix = resolvedDest.endsWith(path.sep) ? resolvedDest : `${resolvedDest}${path.sep}`;
  if (resolvedLink !== resolvedDest && !resolvedLink.startsWith(destPrefix)) {
    throw new Error(`Unsafe tar symlink: target escapes destination ("${rawEntryPath}" -> "${linkTarget}")`);
  }
}

function compareCodepoints(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

async function collectSourceEntries(resolvedSource) {
  const entries = [];
  const walk = async (dir, relPrefix) => {
    const names = (await readdir(dir)).sort(compareCodepoints);
    for (const name of names) {
      const full = path.join(dir, name);
      const relPosix = relPrefix ? `${relPrefix}/${name}` : name;
      // Reject traversal or backslash in source filenames before writing
      const st = await lstat(full);
      if (st.isDirectory()) {
        validateTarEntryPath(relPosix, resolvedSource, true);
        entries.push({ type: "dir", full, relPosix, mode: st.mode & 0o777, size: 0 });
        await walk(full, relPosix);
      } else if (st.isFile()) {
        validateTarEntryPath(relPosix, resolvedSource, false);
        entries.push({ type: "file", full, relPosix, mode: st.mode & 0o777, size: st.size });
      } else if (st.isSymbolicLink()) {
        const validated = validateTarEntryPath(relPosix, resolvedSource, false);
        const linkTarget = await readlink(full);
        validateSymlinkTarget(linkTarget, validated.targetPath, resolvedSource, relPosix);
        entries.push({
          type: "symlink",
          full,
          relPosix,
          mode: st.mode & 0o777,
          size: 0,
          linkTarget: linkTarget.replace(/\\/g, "/"),
        });
      } else {
        throw new Error(`Unsupported filesystem entry type while packing bundle: ${relPosix}`);
      }
    }
  };
  await walk(resolvedSource, "");
  return entries;
}

async function* generateTarBlocks(entries) {
  for (const entry of entries) {
    const tarPath = entry.type === "dir" ? `${entry.relPosix}/` : entry.relPosix;
    const typeflag = entry.type === "dir" ? "5" : entry.type === "symlink" ? "2" : "0";
    const linkTarget = entry.linkTarget ?? "";

    const paxParts = [];
    const needPaxPath = Buffer.byteLength(tarPath, "utf8") > MAX_USTAR_NAME_BYTES || !isAscii(tarPath);
    const needPaxLink =
      linkTarget.length > 0 &&
      (Buffer.byteLength(linkTarget, "utf8") > MAX_USTAR_NAME_BYTES || !isAscii(linkTarget));
    const needPaxSize = entry.size > MAX_OCTAL_SIZE;

    if (needPaxPath) paxParts.push(encodePaxRecord("path", tarPath));
    if (needPaxLink) paxParts.push(encodePaxRecord("linkpath", linkTarget));
    if (needPaxSize) paxParts.push(encodePaxRecord("size", String(entry.size)));

    if (paxParts.length > 0) {
      const paxPayload = Buffer.concat(paxParts);
      const paxHeaderName = makeAsciiFallbackName(`PaxHeaders/${path.posix.basename(entry.relPosix)}`, MAX_USTAR_NAME_BYTES);
      yield buildUstarHeader({
        name: paxHeaderName,
        mode: 0o644,
        size: paxPayload.length,
        typeflag: "x",
      });
      yield paxPayload;
      const paxPad = (TAR_BLOCK_SIZE - (paxPayload.length % TAR_BLOCK_SIZE)) % TAR_BLOCK_SIZE;
      if (paxPad > 0) yield ZERO_BLOCK.subarray(0, paxPad);
    }

    yield buildUstarHeader({
      name: needPaxPath ? makeAsciiFallbackName(tarPath, MAX_USTAR_NAME_BYTES) : tarPath,
      mode: entry.mode,
      size: entry.size,
      typeflag,
      linkname: needPaxLink ? makeAsciiFallbackName(linkTarget, MAX_USTAR_NAME_BYTES) : linkTarget,
    });

    if (entry.type === "file" && entry.size > 0) {
      let written = 0;
      const fh = await open(entry.full, "r");
      try {
        const chunkSize = Math.min(entry.size, 256 * 1024);
        const buf = Buffer.allocUnsafe(chunkSize);
        while (written < entry.size) {
          const toRead = Math.min(chunkSize, entry.size - written);
          const { bytesRead } = await fh.read(buf, 0, toRead, written);
          if (bytesRead === 0) {
            throw new Error(`Unexpected EOF while packing "${entry.relPosix}" (expected ${entry.size} bytes, got ${written})`);
          }
          written += bytesRead;
          yield Buffer.from(buf.subarray(0, bytesRead));
        }
      } finally {
        await fh.close();
      }
      const pad = (TAR_BLOCK_SIZE - (entry.size % TAR_BLOCK_SIZE)) % TAR_BLOCK_SIZE;
      if (pad > 0) yield ZERO_BLOCK.subarray(0, pad);
    }
  }
  yield END_OF_ARCHIVE_BLOCKS;
}

/**
 * Validate a parsed rubato-bundle.json manifest object.
 * Returns an array of human-readable error strings (empty when valid).
 */
export function validateBundleArchiveManifest(manifest) {
  const errors = [];
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    return ["Manifest must be a JSON object"];
  }
  if (manifest.schema === 2) errors.push(...validatePackLayout(manifest));
  else if (manifest.schema !== BUNDLE_ARCHIVE_SCHEMA) {
    errors.push(`Unsupported bundle archive manifest schema: expected ${BUNDLE_ARCHIVE_SCHEMA}, got ${manifest.schema}`);
  }
  if (manifest.schema !== 2 && (
    typeof manifest.archive !== "string" ||
    !manifest.archive.trim() ||
    manifest.archive.includes("/") ||
    manifest.archive.includes("\\") ||
    manifest.archive === "." ||
    manifest.archive === ".."
  )) {
    errors.push(`Invalid manifest "archive" filename: ${JSON.stringify(manifest.archive)}`);
  }
  for (const field of ["version", "commit", "platform", "arch", "builtAt"]) {
    if (typeof manifest[field] !== "string" || !manifest[field].trim()) {
      errors.push(`Manifest missing or empty string field "${field}"`);
    }
  }
  if (manifest.t3Commit !== null && manifest.t3Commit !== undefined && typeof manifest.t3Commit !== "string") {
    errors.push(`Manifest field "t3Commit" must be a string or null`);
  }
  if (typeof manifest.sha256 !== "string" || !SHA256_HEX_RE.test(manifest.sha256)) {
    errors.push(`Manifest field "sha256" must be a 64-char hex digest`);
  }
  if (manifest.stageSha256 !== undefined && (typeof manifest.stageSha256 !== "string" || !SHA256_HEX_RE.test(manifest.stageSha256))) {
    errors.push(`Manifest field "stageSha256" must be a 64-char hex digest`);
  }
  for (const numField of ["archiveBytes", "fileCount", "unpackedBytes"]) {
    if (!Number.isSafeInteger(manifest[numField]) || manifest[numField] < 0) {
      errors.push(`Manifest field "${numField}" must be a non-negative integer`);
    }
  }
  if (manifest.largeFiles !== undefined) {
    if (!manifest.largeFiles || typeof manifest.largeFiles !== "object" || Array.isArray(manifest.largeFiles)) {
      errors.push(`Manifest field "largeFiles" must be an object when present`);
    } else {
      for (const [rel, meta] of Object.entries(manifest.largeFiles)) {
        if (
          !meta ||
          typeof meta !== "object" ||
          !Number.isSafeInteger(meta.size) ||
          meta.size < 0 ||
          typeof meta.sha256 !== "string" ||
          !SHA256_HEX_RE.test(meta.sha256)
        ) {
          errors.push(`Manifest field "largeFiles[${rel}]" must have integer size and 64-char hex sha256`);
          break;
        }
      }
    }
  }
  return errors;
}

/**
 * Read and validate resources/rubato-bundle.json.
 * Returns `null` when the manifest file does not exist; throws if malformed.
 */
export async function readBundleArchiveManifest(resourcesDir) {
  const manifestPath = path.join(path.resolve(resourcesDir), BUNDLE_ARCHIVE_MANIFEST);
  let raw;
  try {
    raw = await readFile(manifestPath, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") return null;
    throw err;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON in ${manifestPath}: ${err instanceof Error ? err.message : String(err)}`);
  }
  const errors = validateBundleArchiveManifest(parsed);
  if (errors.length > 0) {
    throw new Error(`Invalid bundle archive manifest (${manifestPath}): ${errors.join("; ")}`);
  }
  return parsed;
}

/**
 * Pack a staged rubato bundle directory into a deterministic zstd-compressed POSIX/PAX tar archive
 * and write rubato-bundle.json.
 */
export async function packBundleArchive(sourceDir, options = {}) {
  return writeArchive(sourceDir, options);
}

/** Partition the final staged tree exactly once, after collapse and sealing. */
export async function packWindowsBundleV2(sourceDir, { outputDir, manifestMeta = {}, level, nodeAbi = process.versions.modules }) {
  const entries = await collectSourceEntries(path.resolve(sourceDir));
  const partitions = new Map(Object.keys(WINDOWS_PACK_MOUNTS).map(kind => [kind, []]));
  for (const entry of entries) {
    if (entry.type === "symlink") throw new Error(`Links not allowed in Windows packs: ${entry.relPosix}`);
    partitions.get(packForPath(entry.relPosix)).push(entry);
  }
  const packs = [];
  let meta;
  for (const [kind, subset] of partitions) {
    const file = windowsPackFile(kind);
    const { manifest } = await writeArchive(sourceDir, {
      archivePath: path.join(outputDir, file), manifestMeta: { ...manifestMeta, platform: "win32" }, level,
    }, subset);
    meta = manifest;
    const { sha256, archiveBytes, fileCount, unpackedBytes } = manifest;
    packs.push({ kind, file, sha256, archiveBytes, fileCount, unpackedBytes, mountPoints: WINDOWS_PACK_MOUNTS[kind] });
  }
  const { version, commit, t3Commit, platform, arch, builtAt, stageSha256 } = meta;
  const total = key => packs.reduce((n, pack) => n + pack[key], 0);
  const manifest = { schema: 2, version, commit, t3Commit, platform, arch, builtAt, nodeAbi, stageSha256, packs,
    fileCount: total("fileCount"), unpackedBytes: total("unpackedBytes"), archiveBytes: total("archiveBytes") };
  manifest.sha256 = generationDigest(manifest);
  const errors = validateBundleArchiveManifest(manifest);
  if (errors.length) throw new Error(errors.join("; "));
  const manifestPath = path.resolve(outputDir, BUNDLE_ARCHIVE_MANIFEST);
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return { manifest, manifestPath, sha256: manifest.sha256, fileCount: manifest.fileCount,
    archiveBytes: manifest.archiveBytes, unpackedBytes: manifest.unpackedBytes };
}

async function writeArchive(sourceDir, { archivePath, manifestPath, manifestMeta = {}, level = DEFAULT_ZSTD_LEVEL }, subset) {
  if (!sourceDir) throw new Error("packBundleArchive requires sourceDir");
  if (!archivePath) throw new Error("packBundleArchive requires archivePath");
  const resolvedSource = path.resolve(sourceDir);
  const resolvedArchive = path.resolve(archivePath);
  const resolvedManifest = manifestPath ? path.resolve(manifestPath) : null;

  await mkdir(path.dirname(resolvedArchive), { recursive: true });
  if (resolvedManifest) {
    await mkdir(path.dirname(resolvedManifest), { recursive: true });
  }

  let bundleJsonMeta = {};
  const bundleJsonPath = path.join(resolvedSource, "bundle.json");
  if (existsSync(bundleJsonPath)) {
    try {
      bundleJsonMeta = JSON.parse(await readFile(bundleJsonPath, "utf8"));
    } catch {
      bundleJsonMeta = {};
    }
  }

  const entries = subset ?? await collectSourceEntries(resolvedSource);
  let fileCount = 0;
  let unpackedBytes = 0;
  const largeFiles = {};
  for (const entry of entries) {
    if (entry.type === "file") {
      fileCount += 1;
      unpackedBytes += entry.size;
      if (!subset && entry.size > LARGE_FILE_MANIFEST_THRESHOLD) {
        const fileHash = createHash("sha256");
        for await (const chunk of createReadStream(entry.full)) fileHash.update(chunk);
        largeFiles[entry.relPosix] = { size: entry.size, sha256: fileHash.digest("hex") };
      }
    } else if (entry.type === "symlink") {
      fileCount += 1;
    }
  }

  const hash = createHash("sha256");
  let archiveBytes = 0;
  const digestAndCount = new Transform({
    transform(chunk, _encoding, callback) {
      hash.update(chunk);
      archiveBytes += chunk.length;
      callback(null, chunk);
    },
  });

  const zstdParams = {};
  if (typeof zlibConstants.ZSTD_c_compressionLevel === "number") {
    zstdParams[zlibConstants.ZSTD_c_compressionLevel] = level;
  }
  // Put stable dependencies and large assets BEFORE volatile source, receipts
  // and build metadata. A JS edit can only disturb the tail of the stream. Use
  // one zstd frame: some Node decoders silently stop at the first frame.
  // Size alone puts generated JS (rubato-task.js) before half the dependencies.
  const stable = (entry) => /(^|\/)node_modules(\/|$)/.test(entry.relPosix) ||
    (entry.size > LARGE_FILE_MANIFEST_THRESHOLD && /\.(?:exe|dll|node|bin|wasm|onnx|gguf|ttf|otf|woff2?|ico|icns)$/i.test(entry.relPosix));
  const ordered = [...entries.filter(stable), ...entries.filter((entry) => !stable(entry))];
  const merged = { ...bundleJsonMeta, ...manifestMeta };
  // Node 24/26 can finish both a queued last chunk and the final flush,
  // appending an empty second frame. Drain the tar terminator before end().
  const pressure = !merged.platform || merged.platform === "win32" ? { writableHighWaterMark: END_OF_ARCHIVE_BLOCKS.length } : {};
  await pipeline(
    Readable.from(generateTarBlocks(ordered), { objectMode: false }),
    createZstdCompress({ params: zstdParams, ...pressure }),
    digestAndCount,
    createWriteStream(resolvedArchive),
  );

  const sha256 = hash.digest("hex");
  const manifest = {
    schema: BUNDLE_ARCHIVE_SCHEMA,
    archive: path.basename(resolvedArchive),
    version: merged.version ?? "0.0.0",
    commit: merged.commit ?? "unknown",
    t3Commit: merged.t3Commit ?? null,
    platform: merged.platform ?? process.platform,
    arch: merged.arch ?? process.arch,
    builtAt: merged.builtAt ?? new Date().toISOString(),
    sha256,
    archiveBytes,
    fileCount,
    unpackedBytes,
    // macOS acceptance can repack an already notarized .app. Code signing
    // changes native binaries after staging; its receipt is not a Windows seal.
    ...(merged.platform !== "darwin" && existsSync(path.join(resolvedSource, "engine/pi/rubato-pi-stage.json")) ? {
      stageSha256: createHash("sha256").update(await readFile(path.join(resolvedSource, "engine/pi/rubato-pi-stage.json"))).digest("hex"),
    } : {}),
    ...(Object.keys(largeFiles).length > 0 ? { largeFiles } : {}),
  };

  if (resolvedManifest) {
    await writeFile(resolvedManifest, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  }

  return {
    manifest,
    archivePath: resolvedArchive,
    manifestPath: resolvedManifest,
    sha256,
    archiveBytes,
    fileCount,
    unpackedBytes,
  };
}

function computeProgressFraction(filesExtracted, totalFiles, bytesExtracted, totalBytes) {
  const hasFiles = Number.isFinite(totalFiles) && totalFiles > 0;
  const hasBytes = Number.isFinite(totalBytes) && totalBytes > 0;
  if (hasFiles && hasBytes) {
    const fileFrac = Math.min(1, filesExtracted / totalFiles);
    const byteFrac = Math.min(1, bytesExtracted / totalBytes);
    return Math.min(1, Math.max(0, 0.5 * fileFrac + 0.5 * byteFrac));
  }
  if (hasFiles) return Math.min(1, Math.max(0, filesExtracted / totalFiles));
  if (hasBytes) return Math.min(1, Math.max(0, bytesExtracted / totalBytes));
  return null;
}

/**
 * Stream-decompress and extract a rubato-bundle.tar.zst archive into destDir,
 * verifying SHA-256 integrity, rejecting path traversal / symlink escapes, and
 * reporting progress.
 */
export async function extractBundleArchive(
  archivePath,
  destDir,
  {
    expectedSha256,
    packKind,
    totalFiles = null,
    totalBytes = null,
    onProgress,
    concurrency = DEFAULT_EXTRACT_CONCURRENCY,
  } = {},
) {
  if (!archivePath) throw new Error("extractBundleArchive requires archivePath");
  if (!destDir) throw new Error("extractBundleArchive requires destDir");
  if (expectedSha256 !== undefined && expectedSha256 !== null) {
    if (typeof expectedSha256 !== "string" || !SHA256_HEX_RE.test(expectedSha256)) {
      throw new Error(`Invalid expectedSha256: must be a 64-character hex string`);
    }
  }

  const resolvedArchive = path.resolve(archivePath);
  const resolvedDest = path.resolve(destDir);
  await mkdir(resolvedDest, { recursive: true });

  const createdDirs = new Set([resolvedDest]);
  const deferredDirModes = [];
  const createdSymlinks = new Set();
  const inFlightByPath = new Map();
  let inFlightCount = 0;
  let inFlightBytes = 0;
  let firstWriteError = null;
  const poolWaiters = [];

  const notifyWaiters = () => {
    while (
      poolWaiters.length > 0 &&
      (firstWriteError || (inFlightCount < concurrency && inFlightBytes < MAX_INFLIGHT_BYTES))
    ) {
      const resolve = poolWaiters.shift();
      resolve();
    }
  };

  const waitForPoolSlot = async () => {
    while (!firstWriteError && (inFlightCount >= concurrency || inFlightBytes >= MAX_INFLIGHT_BYTES)) {
      await new Promise((resolve) => poolWaiters.push(resolve));
    }
    if (firstWriteError) throw firstWriteError;
  };

  const assertNoSymlinkAncestor = (targetPath) => {
    if (createdSymlinks.size === 0) return;
    if (createdSymlinks.has(targetPath)) {
      throw new Error(`Unsafe tar entry: refusing to overwrite through symlink ("${targetPath}")`);
    }
    let cur = path.dirname(targetPath);
    while (cur !== resolvedDest && cur.startsWith(resolvedDest)) {
      if (createdSymlinks.has(cur)) {
        throw new Error(`Unsafe tar entry: refusing to write through symlink ancestor ("${cur}")`);
      }
      const next = path.dirname(cur);
      if (next === cur) break;
      cur = next;
    }
  };

  const ensureDir = async (dirPath) => {
    if (createdDirs.has(dirPath)) return;
    if (createdSymlinks.has(dirPath)) {
      throw new Error(`Unsafe tar entry: refusing to traverse symlink directory ("${dirPath}")`);
    }
    assertNoSymlinkAncestor(dirPath);
    await mkdir(dirPath, { recursive: true });
    let cur = dirPath;
    while (!createdDirs.has(cur) && cur.startsWith(resolvedDest)) {
      createdDirs.add(cur);
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  };

  let filesExtracted = 0;
  let bytesExtracted = 0;
  let lastProgressEmitAt = 0;

  const emitProgress = (force = false) => {
    if (typeof onProgress !== "function") return;
    const now = Date.now();
    if (!force && filesExtracted > 50 && now - lastProgressEmitAt < 40) return;
    lastProgressEmitAt = now;
    const computed = computeProgressFraction(filesExtracted, totalFiles, bytesExtracted, totalBytes);
    const fraction = force ? (computed !== null || totalFiles === 0 || totalBytes === 0 ? 1 : null) : computed;
    onProgress({
      filesExtracted,
      totalFiles,
      bytesExtracted,
      totalBytes,
      fraction,
    });
  };

  const scheduleSmallFileWrite = async (targetPath, mode, dataBuffer) => {
    await waitForPoolSlot();
    const prev = inFlightByPath.get(targetPath);
    if (prev) await prev;
    if (firstWriteError) throw firstWriteError;

    assertNoSymlinkAncestor(targetPath);
    await ensureDir(path.dirname(targetPath));

    const byteSize = dataBuffer.length;
    inFlightCount += 1;
    inFlightBytes += byteSize;

    const task = (async () => {
      try {
        await writeFile(targetPath, dataBuffer, { mode });
        if (process.platform !== "win32" && (mode & 0o777) !== 0) {
          await chmod(targetPath, mode & 0o777);
        }
        filesExtracted += 1;
        bytesExtracted += byteSize;
        emitProgress(false);
      } catch (err) {
        if (!firstWriteError) firstWriteError = err;
      } finally {
        inFlightCount -= 1;
        inFlightBytes -= byteSize;
        if (inFlightByPath.get(targetPath) === task) {
          inFlightByPath.delete(targetPath);
        }
        notifyWaiters();
      }
    })();
    inFlightByPath.set(targetPath, task);
  };

  const drainAllWrites = async () => {
    while (inFlightByPath.size > 0) {
      await Promise.all([...inFlightByPath.values()]);
    }
    if (firstWriteError) throw firstWriteError;
  };

  // Streaming tar parser state machine
  let carry = Buffer.alloc(0);
  let state = "header"; // "header" | "pax" | "gnuLongName" | "gnuLongLink" | "smallFile" | "largeFile" | "padding" | "eof"
  let sawValidEntryOrEof = false;
  let zeroBlocksSeen = 0;
  let globalPax = {};
  let nextPax = null;
  let nextGnuName = null;
  let nextGnuLink = null;
  let currentEntry = null;
  let remainingBytes = 0;
  let pendingPad = 0;
  let smallChunks = [];
  let largeFileHandle = null;

  const consumeBytes = (n) => {
    const slice = carry.subarray(0, n);
    carry = carry.subarray(n);
    return slice;
  };

  const processCarry = async () => {
    while (true) {
      if (firstWriteError) throw firstWriteError;

      if (state === "eof") {
        if (carry.length < TAR_BLOCK_SIZE) return;
        const block = consumeBytes(TAR_BLOCK_SIZE);
        if (!isZeroBlock(block)) {
          throw new Error("Corrupt tar archive: unexpected non-zero data after end-of-archive marker");
        }
        zeroBlocksSeen += 1;
        continue;
      }

      if (state === "padding") {
        if (carry.length < pendingPad) return;
        consumeBytes(pendingPad);
        pendingPad = 0;
        state = "header";
        continue;
      }

      if (state === "pax" || state === "gnuLongName" || state === "gnuLongLink") {
        if (carry.length < remainingBytes) return;
        const payload = consumeBytes(remainingBytes);
        remainingBytes = 0;
        if (state === "pax") {
          const records = parsePaxRecords(payload);
          if (currentEntry.typeflag === "g") {
            globalPax = { ...globalPax, ...records };
          } else {
            nextPax = { ...(nextPax ?? {}), ...records };
          }
        } else if (state === "gnuLongName") {
          nextGnuName = payload.toString("utf8").replace(/\0+$/, "");
        } else {
          nextGnuLink = payload.toString("utf8").replace(/\0+$/, "");
        }
        currentEntry = null;
        state = pendingPad > 0 ? "padding" : "header";
        continue;
      }

      if (state === "smallFile") {
        const take = Math.min(carry.length, remainingBytes);
        if (take === 0) return;
        smallChunks.push(Buffer.from(consumeBytes(take)));
        remainingBytes -= take;
        if (remainingBytes === 0) {
          const data = smallChunks.length === 1 ? smallChunks[0] : Buffer.concat(smallChunks);
          smallChunks = [];
          const entry = currentEntry;
          currentEntry = null;
          await scheduleSmallFileWrite(entry.targetPath, entry.mode, data);
          state = pendingPad > 0 ? "padding" : "header";
        }
        continue;
      }

      if (state === "largeFile") {
        const take = Math.min(carry.length, remainingBytes);
        if (take === 0) return;
        const chunk = consumeBytes(take);
        let offset = 0;
        while (offset < chunk.length) {
          const { bytesWritten } = await largeFileHandle.write(chunk, offset, chunk.length - offset);
          offset += bytesWritten;
        }
        remainingBytes -= take;
        bytesExtracted += take;
        emitProgress(false);
        if (remainingBytes === 0) {
          const entry = currentEntry;
          const fh = largeFileHandle;
          largeFileHandle = null;
          currentEntry = null;
          await fh.close();
          if (process.platform !== "win32" && (entry.mode & 0o777) !== 0) {
            await chmod(entry.targetPath, entry.mode & 0o777);
          }
          filesExtracted += 1;
          emitProgress(false);
          state = pendingPad > 0 ? "padding" : "header";
        }
        continue;
      }

      // state === "header"
      if (carry.length < TAR_BLOCK_SIZE) return;
      const block = consumeBytes(TAR_BLOCK_SIZE);
      if (isZeroBlock(block)) {
        sawValidEntryOrEof = true;
        zeroBlocksSeen += 1;
        if (nextPax || nextGnuName || nextGnuLink) {
          throw new Error("Truncated tar archive: extended header not followed by entry");
        }
        state = "eof";
        continue;
      }

      verifyTarHeaderChecksum(block);
      sawValidEntryOrEof = true;

      const headerName = readTarString(block, 0, 100);
      const headerPrefix = readTarString(block, 345, 155);
      const mode = readTarNumber(block, 100, 8) & 0o777;
      let size = readTarNumber(block, 124, 12);
      const typeByte = block[156];
      const typeflag = typeByte === 0 ? "0" : String.fromCharCode(typeByte);
      let linkname = readTarString(block, 157, 100);

      pendingPad = (TAR_BLOCK_SIZE - (size % TAR_BLOCK_SIZE)) % TAR_BLOCK_SIZE;

      if (typeflag === "x" || typeflag === "g") {
        currentEntry = { typeflag };
        remainingBytes = size;
        state = "pax";
        continue;
      }
      if (typeflag === "L") {
        currentEntry = { typeflag };
        remainingBytes = size;
        state = "gnuLongName";
        continue;
      }
      if (typeflag === "K") {
        currentEntry = { typeflag };
        remainingBytes = size;
        state = "gnuLongLink";
        continue;
      }

      const pax = nextPax ? { ...globalPax, ...nextPax } : globalPax;
      let rawPath = headerPrefix ? `${headerPrefix}/${headerName}` : headerName;
      if (nextGnuName !== null) rawPath = nextGnuName;
      if (typeof pax.path === "string") rawPath = pax.path;
      if (nextGnuLink !== null) linkname = nextGnuLink;
      if (typeof pax.linkpath === "string") linkname = pax.linkpath;
      if (typeof pax.size === "string") {
        const parsedSize = Number(pax.size);
        if (!Number.isSafeInteger(parsedSize) || parsedSize < 0) {
          throw new Error(`Invalid PAX size "${pax.size}" for "${rawPath}"`);
        }
        size = parsedSize;
        pendingPad = (TAR_BLOCK_SIZE - (size % TAR_BLOCK_SIZE)) % TAR_BLOCK_SIZE;
      }
      nextPax = null;
      nextGnuName = null;
      nextGnuLink = null;

      const isDir = typeflag === "5";
      const validated = validateTarEntryPath(rawPath, resolvedDest, isDir);
      if (packKind && (!validated || packForPath(validated.relPosix) !== packKind || typeflag === "2" ||
          validated.segments.some(part => /[:. ]$|:/.test(part)))) {
        throw new Error(`Unexpected entry in ${packKind} pack: ${rawPath}`);
      }

      if (isDir) {
        if (validated) {
          await ensureDir(validated.targetPath);
          if (process.platform !== "win32" && mode !== 0) {
            deferredDirModes.push({ targetPath: validated.targetPath, mode });
          }
        }
        if (size > 0) {
          state = "padding";
          pendingPad = size + pendingPad;
        }
        continue;
      }

      if (typeflag === "2") {
        await drainAllWrites();
        validateSymlinkTarget(linkname, validated.targetPath, resolvedDest, rawPath);
        await ensureDir(path.dirname(validated.targetPath));
        assertNoSymlinkAncestor(validated.targetPath);
        await symlink(linkname, validated.targetPath);
        createdSymlinks.add(validated.targetPath);
        filesExtracted += 1;
        emitProgress(false);
        continue;
      }

      if (typeflag === "0") {
        const fileMode = mode || 0o644;
        if (size === 0) {
          await scheduleSmallFileWrite(validated.targetPath, fileMode, Buffer.alloc(0));
          continue;
        }
        if (size <= SMALL_FILE_THRESHOLD) {
          currentEntry = { targetPath: validated.targetPath, mode: fileMode, size };
          remainingBytes = size;
          smallChunks = [];
          state = "smallFile";
          continue;
        }
        // Large file: flush any prior pending write on same path and stream directly to FileHandle
        const prev = inFlightByPath.get(validated.targetPath);
        if (prev) await prev;
        assertNoSymlinkAncestor(validated.targetPath);
        await ensureDir(path.dirname(validated.targetPath));
        largeFileHandle = await open(validated.targetPath, "w", fileMode);
        currentEntry = { targetPath: validated.targetPath, mode: fileMode, size };
        remainingBytes = size;
        state = "largeFile";
        continue;
      }

      throw new Error(`Unsupported tar entry type "${typeflag}" for "${rawPath}"`);
    }
  };

  const hash = createHash("sha256");
  let archiveBytes = 0;
  const hashStream = new Transform({
    transform(chunk, _encoding, callback) {
      hash.update(chunk);
      archiveBytes += chunk.length;
      callback(null, chunk);
    },
  });
  const decompressor = createZstdDecompress();
  const readStream = createReadStream(resolvedArchive);

  // Wire read -> hash -> zstd decompress and consume decompressed tar chunks
  const pipelineDone = pipeline(readStream, hashStream, decompressor).catch((err) => {
    throw err;
  });
  // Avoid unhandled rejection if consumer throws first
  pipelineDone.catch(() => {});

  try {
    for await (const chunk of decompressor) {
      carry = carry.length === 0 ? chunk : Buffer.concat([carry, chunk]);
      await processCarry();
    }
    await pipelineDone;
    await drainAllWrites();
    if (process.platform !== "win32" && deferredDirModes.length > 0) {
      for (let i = deferredDirModes.length - 1; i >= 0; i--) {
        await chmod(deferredDirModes[i].targetPath, deferredDirModes[i].mode);
      }
    }

    if (!sawValidEntryOrEof || state !== "eof" || zeroBlocksSeen < 1) {
      throw new Error(
        `Truncated or empty tar archive (state="${state}", zeroBlocks=${zeroBlocksSeen}, remaining=${remainingBytes})`,
      );
    }
    if (carry.length > 0) {
      throw new Error(`Truncated tar archive: ${carry.length} trailing unaligned byte(s)`);
    }
    if (nextPax || nextGnuName || nextGnuLink) {
      throw new Error("Truncated tar archive: dangling extended header at EOF");
    }
  } catch (err) {
    if (largeFileHandle) {
      try { await largeFileHandle.close(); } catch {}
      largeFileHandle = null;
    }
    // Wait briefly for in-flight writes so caller can safely rm destDir in finally
    await Promise.allSettled([...inFlightByPath.values()]);
    throw err;
  }

  const actualSha256 = hash.digest("hex");
  if (expectedSha256 && actualSha256 !== expectedSha256.toLowerCase()) {
    throw new Error(
      `Bundle archive SHA-256 mismatch: expected ${expectedSha256.toLowerCase()}, got ${actualSha256}`,
    );
  }

  emitProgress(true);

  return {
    filesExtracted,
    bytesExtracted,
    archiveBytes,
    sha256: actualSha256,
  };
}
