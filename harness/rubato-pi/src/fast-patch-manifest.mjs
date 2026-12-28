// Shared by the fixed Windows loader and release CI. No dependencies from a downloaded runtime.
import { createHash, createPublicKey, sign, verify } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { promises as disk } from 'node:fs';
import path from 'node:path';

export const FAST_PATCH_KEY_ID = 'win-fast-patch-2026-1';
export const FAST_PATCH_KEYS = Object.freeze({
  [FAST_PATCH_KEY_ID]: Object.freeze({
    fingerprintSha256: '100a3934b8bcde56c8c00984c09e765a9a4ce83857bb880e4a7126f004e647f8',
    publicKeyPem: `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAcdBFCsNBJbDJTX3JJLZ2b+3/rLqhD2mVpCR+V4oRZJY=
-----END PUBLIC KEY-----
`,
  }),
});
export const FAST_PATCH_FILE = 'windows-fast-patch.json';
export const RUNTIME_FILE = 'windows-fast-patch-runtime.json';
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  if (value === null || ['string', 'boolean'].includes(typeof value) || Number.isFinite(value)) return JSON.stringify(value);
  throw new Error('Not a JSON value');
}

export function shellCompatHash({ electronVersion, nodeVersion, arch, abi, nativeDigests }) {
  if (![electronVersion, nodeVersion, arch, abi].every(Boolean) || !nativeDigests) throw new Error('Incomplete shell identity');
  return sha256(canonicalJson({ electronVersion, nodeVersion, arch, abi, nativeDigests }));
}

export async function measure(file, fs = { createReadStream, promises: { lstat } }) {
  const stat = await fs.promises.lstat(file);
  if (!stat.isFile()) throw new Error('Expected a regular release file');
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return { bytes: stat.size, sha256: hash.digest('hex') };
}

// ASAR offsets and root package versions vary between builds. Everything else is content.
function requireAsar(condition) {
  if (!condition) throw new Error('Invalid fixed-shell ASAR');
}
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function parseAsarJson(bytes) {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const value = JSON.parse(text);
  requireAsar(object(value));
  // JSON.parse alone silently accepts duplicate names. Count all object keys in the parsed
  // tree and compare to the raw string tokens followed by a colon (including escaped names).
  let keys = 0;
  for (const token of text.matchAll(/"(?:[^"\\]|\\.)*"\s*(:)?/g)) if (token[1]) keys++;
  const visit = (node, depth) => {
    requireAsar(depth < 128);
    if (node === null || typeof node !== 'object') return;
    if (!Array.isArray(node)) keys -= Object.keys(node).length;
    for (const child of Object.values(node)) visit(child, depth + 1);
  };
  visit(value, 0);
  requireAsar(keys === 0);
  return value;
}

async function asarTree(file, fs) {
  const handle = await fs.promises.open(file, 'r');
  try {
    const stat = await handle.stat();
    requireAsar(stat.isFile() && Number.isSafeInteger(stat.size) && stat.size >= 16);
    const read = async (start, size) => {
      requireAsar(start >= 0 && size >= 0 && start + size <= stat.size);
      const buffer = Buffer.allocUnsafe(size);
      for (let at = 0; at < size;) {
        const { bytesRead } = await handle.read(buffer, at, size - at, start + at);
        requireAsar(bytesRead > 0);
        at += bytesRead;
      }
      return buffer;
    };
    const preamble = await read(0, 16);
    const length = preamble.readUInt32LE(12);
    const padded = Math.ceil(length / 4) * 4;
    requireAsar(length > 0 && length <= 64 * 1024 ** 2 && preamble.readUInt32LE(0) === 4 &&
      preamble.readUInt32LE(4) === padded + 8 && preamble.readUInt32LE(8) === padded + 4);
    const header = await read(16, padded);
    requireAsar(header.subarray(length).every(byte => byte === 0));
    const tree = parseAsarJson(header.subarray(0, length));
    const base = 16 + padded;
    const records = new Map(), packed = [], external = [], links = [];
    const nameOk = name => name.length > 0 && !/[\x00-\x1f<>:"/\\|?*]|[. ]$/.test(name) &&
      !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name);
    const walk = (name, node) => {
      requireAsar(object(node) && !records.has(name));
      for (const flag of ['unpacked', 'executable']) requireAsar(!(flag in node) || typeof node[flag] === 'boolean');
      if ('files' in node) {
        const { files, ...flags } = node;
        requireAsar(object(files) && Object.keys(flags).every(k => k === 'unpacked'));
        records.set(name, ['directory', flags]);
        const siblings = new Set();
        for (const [child, entry] of Object.entries(files)) {
          requireAsar(nameOk(child) && !siblings.has(child.toLowerCase()));
          siblings.add(child.toLowerCase());
          walk(name ? `${name}/${child}` : child, entry);
        }
        return;
      }
      if ('link' in node) {
        requireAsar(Object.keys(node).every(k => ['link', 'unpacked'].includes(k)) &&
          typeof node.link === 'string' && node.link.split('/').every(nameOk));
        records.set(name, ['link', node]);
        links.push(name);
        return;
      }
      requireAsar(Object.keys(node).every(k => ['offset', 'size', 'integrity', 'unpacked', 'executable'].includes(k)) &&
        Number.isSafeInteger(node.size) && node.size >= 0 && node.size <= 0xffffffff);
      const { integrity } = node;
      if ('integrity' in node) {
        requireAsar(object(integrity) && Object.keys(integrity).length === 4 && integrity.algorithm === 'SHA256' &&
          digest(integrity.hash) && Number.isSafeInteger(integrity.blockSize) && integrity.blockSize > 0 &&
          Array.isArray(integrity.blocks) && integrity.blocks.length === Math.max(1, Math.ceil(node.size / integrity.blockSize)) &&
          integrity.blocks.every(digest));
      }
      if (node.unpacked) {
        requireAsar(!('offset' in node));
        external.push({ name, node });
      } else {
        requireAsar(typeof node.offset === 'string' && /^(0|[1-9]\d*)$/.test(node.offset));
        const offset = Number(node.offset);
        requireAsar(Number.isSafeInteger(offset) && offset + node.size <= stat.size - base);
        packed.push({ name, node, offset });
      }
      records.set(name, null);
    };
    requireAsar(object(tree.files) && object(tree.files['package.json']) && typeof tree.files['package.json'].offset === 'string');
    walk('', tree);
    for (const name of links) {
      let target = name;
      const seen = new Set();
      while (records.get(target)?.[0] === 'link') {
        requireAsar(!seen.has(target));
        seen.add(target);
        target = records.get(target)[1].link;
      }
      requireAsar(records.has(target));
    }
    // @electron/asar can deduplicate exact ranges. Reject partial overlaps, holes and trailing data.
    packed.sort((a, b) => a.offset - b.offset || a.node.size - b.node.size);
    let end = 0, previousOffset = -1, previousSize = -1;
    let window = Buffer.alloc(0), windowOffset = 0;
    for (const { name, offset, node } of packed) {
      const { offset: ignored, ...meta } = node;
      const { size, integrity } = meta;
      requireAsar((offset === end || (offset === previousOffset && size === previousSize)) && size <= 512 * 1024 ** 2);
      end = offset + size;
      previousOffset = offset;
      previousSize = size;
      // Read in physical order. Thousands of tiny JS files should cost a handful of reads.
      if (offset + size > windowOffset + window.length) {
        windowOffset = offset;
        window = await read(base + offset, Math.min(stat.size - base - offset, Math.max(4 * 1024 ** 2, size)));
      }
      const bytes = window.subarray(offset - windowOffset, offset - windowOffset + size);
      const hash = sha256(bytes);
      if (integrity) {
        requireAsar(hash === integrity.hash);
        if (integrity.blocks.length === 1) requireAsar(hash === integrity.blocks[0]);
        else integrity.blocks.forEach((block, i) => requireAsar(block === sha256(bytes.subarray(
          i * integrity.blockSize, (i + 1) * integrity.blockSize))));
      }
      if (name === 'package.json') {
        requireAsar(size <= 1024 ** 2);
        const pkg = parseAsarJson(bytes);
        requireAsar(semver(pkg.version));
        delete pkg.version;
        const canonical = Buffer.from(canonicalJson(pkg));
        // Size, hash and block hashes are derived from the versioned bytes, not independent fields.
        meta.size = canonical.length;
        if (integrity) meta.integrity = { algorithm: integrity.algorithm, blockSize: integrity.blockSize };
        records.set(name, ['file', meta, sha256(canonical)]);
      } else records.set(name, ['file', meta, hash]);
    }
    requireAsar(base + end === stat.size);
    // Native signing can change an unpacked file after ASAR creation. Bind *both* the original
    // header and the final deployed bytes; never use the header digest as a proxy for those bytes.
    if (external.length > 0) {
      const unpackedDir = `${file}.unpacked`;
      const unpackedStat = await fs.promises.lstat(unpackedDir);
      requireAsar(unpackedStat.isDirectory() && !unpackedStat.isSymbolicLink());
      const unpackedRoot = await fs.promises.realpath(unpackedDir);
      for (const { name, node } of external) {
        const expected = path.join(unpackedRoot, name);
        const resolved = await fs.promises.realpath(expected);
        requireAsar(path.relative(expected, resolved) === '');
        records.set(name, ['external', node, await measure(resolved, fs)]);
      }
    }
    const result = createHash('sha256');
    for (const name of [...records.keys()].sort()) result.update(canonicalJson([name, records.get(name)]) + '\n');
    return result.digest('hex');
  } finally { await handle.close(); }
}

// Electron virtualizes .asar paths. Its caller supplies original-fs to read the actual archives.
export async function hashInstalledAsars(resources, fs = { createReadStream, promises: disk }) {
  const [app, server] = await Promise.all(['app.asar', 'server.asar'].map(name => asarTree(path.join(resources, name), fs)));
  return { app, server };
}

// Both CI and the fixed loader must use the same names, ABI and post-signing bytes.
export async function hashInstalledShell(resources, { electronVersion, nodeVersion, arch, abi }) {
  const node = path.join(resources, 'engine', 'node.exe');
  const nativeDigests = { 'engine/node.exe': (await measure(node)).sha256 };
  for (const dir of ['app.asar.unpacked', 'server.asar.unpacked']) {
    const root = path.join(resources, dir);
    const files = await readdir(root, { recursive: true, withFileTypes: true }).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return [];
    });
    for (const file of files) {
      if (file.isDirectory()) continue;
      const absolute = path.join(file.parentPath, file.name);
      nativeDigests[path.relative(resources, absolute).split(path.sep).join('/')] = (await measure(absolute)).sha256;
    }
  }
  return shellCompatHash({ electronVersion, nodeVersion, arch, abi, nativeDigests });
}

export function signFastPatchManifest(unsigned, privateKey) {
  if ('signature' in unsigned) throw new Error('Already signed');
  return { ...unsigned, signature: sign(null, Buffer.from(canonicalJson(unsigned)), privateKey).toString('base64') };
}

const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const positive = n => Number.isSafeInteger(n) && n > 0;
const kinds = new Set(['deps', 'engine-deps', 'assets', 'app']);
export function safePackName(name) {
  return typeof name === 'string' && /^[a-z0-9][a-z0-9._-]{0,178}[a-z0-9]$/i.test(name) &&
    !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name) &&
    ![RUNTIME_FILE, FAST_PATCH_FILE, 'rubato-bundle.json'].includes(name.toLowerCase());
}
function validPacks(packs) {
  const files = new Set(), seen = new Set();
  return Array.isArray(packs) && packs.length > 0 && packs.length <= kinds.size && packs.every(p => {
    if (!p || !kinds.has(p.kind) || !safePackName(p.file) || !digest(p.sha256) || !positive(p.bytes) ||
        ('fileCount' in p && !(Number.isSafeInteger(p.fileCount) && p.fileCount >= 0)) || seen.has(p.kind) || files.has(p.file.toLowerCase())) return false;
    seen.add(p.kind);
    files.add(p.file.toLowerCase());
    return true;
  });
}

function semver(value) {
  if (typeof value !== 'string' || value.length > 128) return null;
  const parts = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*))?(?:\+[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/.exec(value);
  if (!parts) return null;
  const pre = parts[4]?.split('.');
  if (pre?.some(id => /^0\d+$/.test(id))) return null;
  return [...parts.slice(1, 4), ...(pre ?? [null])];
}
function newer(a, b) {
  const x = semver(a), y = semver(b);
  if (!x || !y) return false;
  for (let i = 0; i < x.length; ++i) {
    const l = x[i], r = y[i];
    if (l === r) continue;
    if (l === null || r === undefined) return true;
    if (r === null) return false;
    const ln = /^\d+$/.test(l), rn = /^\d+$/.test(r);
    if (ln !== rn) return rn;
    return ln ? BigInt(l) > BigInt(r) : l > r;
  }
  return false;
}
const timestamp = s => typeof s === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(s) ? Date.parse(s) : NaN;
const reject = reason => ({ ok: false, reason, fallbackToFullInstaller: true });

export function verifyFastPatchManifest(input, policy, trustedKeys = FAST_PATCH_KEYS) {
  try {
    const { signature, ...m } = input;
    if (typeof m.keyId !== 'string' || !Object.hasOwn(trustedKeys, m.keyId)) return reject('unknown-key');
    const key = trustedKeys[m.keyId];
    const publicKey = createPublicKey(key.publicKeyPem);
    if (publicKey.asymmetricKeyType !== 'ed25519' || sha256(key.publicKeyPem) !== key.fingerprintSha256 ||
        typeof signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(signature) ||
        Buffer.from(signature, 'base64').toString('base64') !== signature ||
        !verify(null, Buffer.from(canonicalJson(m)), publicKey, Buffer.from(signature, 'base64'))) return reject('signature');
    if (m.schema !== 1 || m.platform !== 'win32' || m.arch !== 'x64' || m.channel !== (policy.channel ?? 'stable') ||
        !digest(m.runtimeManifestSha256) || !validPacks(m.packs)) return reject('schema');
    const now = policy.now ?? Date.now();
    if (!(timestamp(m.publishedAt) <= now && now <= timestamp(m.expiresAt))) return reject('validity-window');
    if (!positive(m.sequence) || !Number.isSafeInteger(policy.currentSequence) || policy.currentSequence < 0 ||
        m.sequence <= policy.currentSequence || !newer(m.version, policy.currentVersion)) return reject('replay');
    if (!digest(m.shellAsars?.app) || !digest(m.shellAsars?.server) ||
        policy.shellAsars?.app !== m.shellAsars.app || policy.shellAsars?.server !== m.shellAsars.server) {
      return reject('shell-asar-changed');
    }
    if (!positive(m.minBootstrapVersion) || !positive(policy.bootstrapVersion) || policy.bootstrapVersion < m.minBootstrapVersion ||
        !digest(m.shellCompatHash) || m.shellCompatHash !== policy.localShellCompatHash) return reject('incompatible-shell');
    return { ok: true, manifest: input };
  } catch { return reject('invalid-manifest'); }
}
