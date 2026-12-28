import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import { FAST_PATCH_KEYS, FAST_PATCH_KEY_ID, canonicalJson, sha256, shellCompatHash, signFastPatchManifest, verifyFastPatchManifest } from '../../src/fast-patch-manifest.mjs';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
const keys = { test: { publicKeyPem, fingerprintSha256: sha256(publicKeyPem) } };
const identity = { electronVersion: '43', nodeVersion: '24', abi: '144', arch: 'x64', nativeDigests: { a: sha256('a'), b: sha256('b') } };
const shell = shellCompatHash(identity);
const shellAsars = { app: sha256('app'), server: sha256('server') };
const policy = { shellAsars, currentVersion: '1.2.3', currentSequence: 1, localShellCompatHash: shell, bootstrapVersion: 1, now: 1000 };
const pack = { kind: 'app', file: 'rubato-app.tar.zst', bytes: 42, sha256: sha256('pack') };
const sign = changes => signFastPatchManifest({ schema: 1, keyId: 'test', version: '1.2.4', sequence: 2,
  channel: 'stable', platform: 'win32', arch: 'x64', publishedAt: new Date(0).toISOString(), expiresAt: new Date(1000).toISOString(),
  minBootstrapVersion: 1, shellAsars, shellCompatHash: shell, runtimeManifestSha256: sha256('runtime'), packs: [pack], ...changes }, privateKey);
const verify = manifest => verifyFastPatchManifest(manifest, policy, keys);

test('pin fingerprint covers PEM including final newline; signed canonical JSON is independent of insertion order', () => {
  const pin = FAST_PATCH_KEYS[FAST_PATCH_KEY_ID];
  assert.equal(sha256(pin.publicKeyPem), pin.fingerprintSha256);
  assert.equal(canonicalJson({ z: [{ b: 'é', a: 2 }], a: true }), '{"a":true,"z":[{"a":2,"b":"é"}]}');
  assert.equal(shellCompatHash({ ...identity, nativeDigests: { b: sha256('b'), a: sha256('a') } }), shell);
  for (const field of Object.keys(identity)) assert.notEqual(shellCompatHash({ ...identity, [field]: 'changed' }), shell);
  assert.ok(verify(Object.fromEntries(Object.entries(sign()).reverse())).ok);
  assert.equal(verifyFastPatchManifest(sign(), policy).ok, false);
});

test('invalid signatures, rollback, expiry, incompatible shells and malformed signed entries fail closed', () => {
  for (const input of [null, {}, { ...sign(), signature: undefined }, { ...sign(), sequence: 5 }, ...[
    { schema: 2 }, { keyId: 'constructor' }, { arch: 'arm64' }, { platform: 'linux' }, { channel: 'beta' },
    { expiresAt: new Date(999).toISOString() }, { publishedAt: 'bad' }, { version: '1.2.3' }, { version: '01.2.4' },
    { version: '1.2.3-beta' }, { sequence: 1 }, { sequence: 2.1 }, { minBootstrapVersion: 2 }, { shellCompatHash: sha256('other') },
    { packs: [] }, { packs: [pack, pack] }, { packs: [{ ...pack, bytes: -1 }] }, { runtimeManifestSha256: null },
    ...['../x', 'C:x', 'a/b', 'a\\b', 'nul.txt', 'a..', 'x:stream', 'a%2fb', 'a\0b'].map(file => ({ packs: [{ ...pack, file }] })),
  ].map(sign)]) {
    const result = verify(input);
    assert.equal(result.ok, false);
    assert.equal(result.fallbackToFullInstaller, true);
  }
});

test('only the native shell and ABI, not volatile ASAR content, define compatibility', async t => {
  const { hashInstalledShell } = await import('../../src/fast-patch-manifest.mjs');
  const { mkdir, mkdtemp, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const resources = await mkdtemp(path.join(tmpdir(), 'rb-shell-'));
  t.after(() => rm(resources, { recursive: true, force: true }));
  const native = path.join(resources, 'server.asar.unpacked', 'node_modules', 'binding.node');
  await mkdir(path.dirname(native), { recursive: true });
  await mkdir(path.join(resources, 'engine'));
  await writeFile(path.join(resources, 'engine', 'node.exe'), 'node');
  await writeFile(native, 'v1');
  const first = await hashInstalledShell(resources, identity);
  await writeFile(path.join(resources, 'app.asar'), 'new release');
  assert.equal(await hashInstalledShell(resources, identity), first);
  await writeFile(native, 'v2');
  assert.notEqual(await hashInstalledShell(resources, identity), first);
});


test('both signed ASAR digests must be present and byte-identical to the installed shell', () => {
  for (const asars of [null, {}, { ...shellAsars, app: sha256('other') }, { ...shellAsars, server: sha256('other') }]) {
    assert.equal(verify(sign({ shellAsars: asars })).reason, 'shell-asar-changed');
    assert.equal(verifyFastPatchManifest(sign(), { ...policy, shellAsars: asars }, keys).reason, 'shell-asar-changed');
  }
});

// Real Pickle layout, integrity hashes, deduplication, a link and an unpacked payload.
test('ASAR compatibility ignores only the root version and derived archive layout', async t => {
  const { hashInstalledAsars } = await import('../../src/fast-patch-manifest.mjs');
  const { mkdir, mkdtemp, realpath, rm, symlink, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const resources = await realpath(await mkdtemp(path.join(tmpdir(), 'rb-asars-')));
  t.after(() => rm(resources, { recursive: true, force: true }));
  const external = path.join(resources, 'app.asar.unpacked');
  await mkdir(external);
  await writeFile(path.join(external, 'native.node'), 'native');
  const make = ({ version = '0.2.42', pkg = {}, changes = {}, edit = () => {}, rawPkg, padded = false } = {}) => {
    const chunks = [];
    let offset = 0;
    const entry = (name, value) => {
      const bytes = Buffer.from(changes[name] ?? value);
      const item = { size: bytes.length, offset: String(offset), integrity: {
        algorithm: 'SHA256', hash: sha256(bytes), blockSize: 4194304, blocks: [sha256(bytes)],
      } };
      chunks.push(bytes);
      offset += bytes.length;
      return item;
    };
    const files = {
      'package.json': entry('package.json', rawPkg ?? JSON.stringify({ name: 'a', version, main: 'a.js', dependencies: { b: '1' }, ...pkg })),
      'a.js': entry('a.js', 'foo'), 'page.html': entry('page.html', 'bar'), 'style.css': entry('style.css', 'baz'),
      'asset.png': entry('asset.png', Buffer.from([0, 0xff])),
      nested: { files: { 'package.json': entry('nested', '{"version":"0.2.42"}') } },
      'native.node': { unpacked: true, size: 6 }, alias: { link: 'a.js' },
    };
    files.duplicate = { ...files['a.js'] };
    edit(files);
    const json = Buffer.from(JSON.stringify({ files }) + (padded ? ' '.repeat(1024) : ''));
    const pickle = Buffer.alloc(16 + Math.ceil(json.length / 4) * 4);
    [4, pickle.length - 8, pickle.length - 12, json.length].forEach((n, i) => pickle.writeUInt32LE(n, i * 4));
    json.copy(pickle, 16);
    return Buffer.concat([pickle, ...chunks]);
  };
  const app = path.join(resources, 'app.asar');
  await mkdir(path.join(resources, 'server.asar.unpacked'));
  await writeFile(path.join(resources, 'server.asar.unpacked', 'native.node'), 'native');
  await writeFile(path.join(resources, 'server.asar'), make());
  const hash = async bytes => { await writeFile(app, bytes); return (await hashInstalledAsars(resources)).app; };
  const base = await hash(make());
  assert.equal(await hash(make({ version: '0.2.43' })), base);
  assert.equal(await hash(make({ version: '0.2.100', padded: true })), base);
  // Ancestor symlinks/junctions (or Windows 8.3 short paths) above resources must not fail verification,
  // while an interior symlink inside *.asar.unpacked must still be rejected.
  const aliasRoot = await mkdtemp(path.join(tmpdir(), 'rb-asars-alias-'));
  t.after(() => rm(aliasRoot, { recursive: true, force: true }));
  const aliasedResources = path.join(aliasRoot, 'res-link');
  await symlink(resources, aliasedResources, 'junction');
  assert.equal((await hashInstalledAsars(aliasedResources)).app, base);
  for (const opts of [
    ...[{ name: 'other' }, { main: 'b.js' }, { type: 'module' }, { dependencies: { b: '2' } },
      { devDependencies: { x: '*' } }, { productName: 'other' }].map(pkg => ({ pkg })),
    ...['nested', 'a.js', 'page.html', 'style.css', 'asset.png'].map(name => ({ changes: { [name]: 'changed' } })),
    { edit: f => { f['a.js'].executable = true; } }, { edit: f => { f.alias.link = 'page.html'; } },
    { edit: f => { f.nested.unpacked = true; } }, { edit: f => { f.extra = { files: {} }; } },
  ]) assert.notEqual(await hash(make(opts)), base);
  await writeFile(path.join(external, 'native.node'), 'edited');
  assert.notEqual(await hash(make()), base);
  for (const edit of [
    f => { f['a.js'].offset = '1'; }, f => { f['a.js'].offset = '10000000'; }, f => { f['a.js'].size = -1; },
    f => { f['a.js'].executable = 'yes'; }, f => { f.alias.link = '../bad'; }, f => { f.alias.link = 'alias'; },
    f => { f['a.js'].unpacked = true; }, f => { f['native.node'].unpacked = false; }, f => { f['../x'] = f.alias; },
    f => { f['package.json'].integrity.hash = sha256('bad'); }, f => { delete f['package.json']; },
  ]) await assert.rejects(hash(make({ edit })));
  await assert.rejects(hash(make({ rawPkg: '{"version":"0.2.42","version":"0.2.43"}' })));
  for (const offset of [0, 4, 8, 12, 16, make().length - 1]) {
    const bytes = make();
    bytes[offset] ^= 0xff;
    await assert.rejects(hash(bytes));
  }
  await assert.rejects(hash(make().subarray(0, 15)));
  await assert.rejects(hash(Buffer.concat([make(), Buffer.from([0])])));
  if (process.platform !== 'win32') {
    const outside = path.join(aliasRoot, 'outside.node');
    await writeFile(outside, 'native');
    await rm(path.join(external, 'native.node'));
    await symlink(outside, path.join(external, 'native.node'));
    await assert.rejects(hash(make()));
  }
});
