import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FAST_PATCH_FILE, FAST_PATCH_KEY_ID, RUNTIME_FILE, hashInstalledAsars, sha256 } from '../../rubato-pi/src/fast-patch-manifest.mjs';
import { signWindowsFastPatch } from '../packaging/sign-fast-patch.mjs';
import { stampReleasePackageJsons, stabilizeWindowsClientManifest } from '../packaging/build-desktop-release.mjs';

test('Windows build inputs stay stable across releases and worker completion order', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rb-build-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const app of ['desktop', 'server']) {
    const folder = path.join(dir, 'apps', app);
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, 'package.json'), JSON.stringify({ name: app, version: '1.0.0' }));
  }
  const file = path.join(dir, 'apps/server/dist/client/.vite/manifest.json');
  await mkdir(path.dirname(file), { recursive: true });
  const entries = { z: { imports: ['z', 'a'] }, a: { file: 'worker.js' } };
  async function build(version, manifest) {
    const packages = await stampReleasePackageJsons(dir, version, 'win32');
    await writeFile(file, JSON.stringify(manifest));
    await stabilizeWindowsClientManifest(dir);
    return Promise.all([...packages, file].map(filename => readFile(filename, 'utf8')));
  }
  const first = await build('0.2.42', entries);
  assert.deepEqual(await build('0.2.43', { a: entries.a, z: entries.z }), first);
  assert.equal(JSON.parse(first[0]).version, '1.0.0');
  assert.equal(JSON.parse(first[1]).version, '1.0.0');
  assert.deepEqual(JSON.parse(first[2]), entries);
});

async function writeShell(resources, version, code = 'main') {
  for (const name of ['app.asar', 'server.asar']) {
    const pkg = Buffer.from(JSON.stringify({ version, name, main: 'main.js', type: 'module' }));
    const entry = (data, offset) => ({ size: data.length, offset: String(offset), integrity: {
      algorithm: 'SHA256', hash: sha256(data), blockSize: 4 * 1024 ** 2, blocks: [sha256(data)],
    } });
    const json = Buffer.from(JSON.stringify({ files: { 'package.json': entry(pkg, 0), 'main.js': entry(code, pkg.length) } }));
    const prefix = Buffer.alloc(16 + Math.ceil(json.length / 4) * 4);
    [4, prefix.length - 8, prefix.length - 12, json.length].forEach((n, i) => prefix.writeUInt32LE(n, i * 4));
    json.copy(prefix, 16);
    await writeFile(path.join(resources, name), Buffer.concat([prefix, pkg, Buffer.from(code)]));
  }
}

test('release binds both fixed ASARs and signs all four runtime packs after checking runtime bytes and the configured key', async t => {
  const temp = async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'rb-sign-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    return dir;
  };
  const resources = await temp(), output = await temp();
  const packs = ['deps', 'engine-deps', 'assets', 'app'].map(kind => ({ kind, file: `rubato-${kind}.tar.zst`,
    fileCount: 1, sha256: sha256(kind), archiveBytes: kind.length }));
  for (const p of packs) await writeFile(path.join(resources, p.file), p.kind);
  const version = '0.2.43';
  await writeShell(resources, version);
  await writeFile(path.join(resources, 'rubato-bundle.json'), JSON.stringify({ schema: 2, version, platform: 'win32', arch: 'x64', packs }));
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
  const opts = { resources, output, version, sequence: 4, shellHash: sha256('shell'), privateKey };
  await assert.rejects(signWindowsFastPatch(opts), /self-check/);
  const trustedKeys = { [FAST_PATCH_KEY_ID]: { publicKeyPem, fingerprintSha256: sha256(publicKeyPem) } };
  const signed = await signWindowsFastPatch({ ...opts, trustedKeys });
  assert.deepEqual(JSON.parse(await readFile(path.join(output, FAST_PATCH_FILE))), signed);
  assert.equal(sha256(await readFile(path.join(output, RUNTIME_FILE))), signed.runtimeManifestSha256);
  assert.equal(signed.packs.length, 4);
  await writeShell(resources, '0.2.42');
  assert.deepEqual(signed.shellAsars, await hashInstalledAsars(resources));
  await writeShell(resources, '0.2.42', 'diff');
  assert.notDeepEqual(signed.shellAsars, await hashInstalledAsars(resources));
  await writeFile(path.join(resources, 'server.asar'), 'corrupt');
  await assert.rejects(signWindowsFastPatch({ ...opts, trustedKeys }), /ASAR/);
  for (const pack of signed.packs) assert.equal(sha256(await readFile(path.join(output, pack.file))), pack.sha256);
  await writeFile(path.join(resources, packs[0].file), 'bad');
  await assert.rejects(signWindowsFastPatch({ ...opts, trustedKeys }), /does not match/);
});

test('CLI fails without leaking credentials, workflow scopes key to one step', async () => {
  const source = await readFile(new URL('../../../.github/workflows/desktop-release.yml', import.meta.url), 'utf8');
  assert.equal(source.match(/secrets\.RUBATO_FAST_PATCH_SIGNING_KEY/g)?.length, 1);
  assert.match(source, /Sign Windows fast-patch assets\s+if: \$\{\{ !inputs.dry_run \}\}/);
  const result = spawnSync(process.execPath, [path.resolve(import.meta.dirname, '../packaging/sign-fast-patch.mjs')],
    { encoding: 'utf8', env: { RUBATO_FAST_PATCH_SIGNING_KEY: 'do-not-print-me' } });
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout + result.stderr, /do-not-print-me/);
});

test('two real v2 releases: verify, pre-stage, launch and roll back without re-downloading stable packs', async t => {
  const { mkdir, realpath } = await import('node:fs/promises');
  const { packWindowsBundleV2 } = await import('../../rubato-pi/src/bundle-archive.mjs');
  const { verifyFastPatchManifest } = await import('../../rubato-pi/src/fast-patch-manifest.mjs');
  const { openWindowsPatchSession } = await import('../overlay/apps/desktop/src/updates/RubatoFastPatch.ts');
  const { fastPatchDirectory } = await import('../overlay/apps/desktop/src/updates/RubatoFastPatchBootstrap.ts');
  const unpack = await import('../overlay/apps/desktop/src/rubato/RubatoBundleUnpack.ts');
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'rb-fast-channel-')));
  t.after(() => rm(root, { force: true, recursive: true }));
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
  const keys = { [FAST_PATCH_KEY_ID]: { publicKeyPem, fingerprintSha256: sha256(publicKeyPem) } };
  const env = { LOCALAPPDATA: root }, source = path.join(root, 'source');
  const put = async (name, data) => {
    const file = path.join(source, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, data);
  };
  await put('node_modules/example/index.js', 'dep');
  await put('harness/skills/example/SKILL.md', 'asset');
  await put('engine/pi/package.json', '{}');
  await put('engine/pi/package-lock.json', '{}');
  const files = [];
  for (const hook of ['dist/main.js', 'dist/main.d.ts', 'dist/core/agent-session-services.js', 'dist/core/agent-session-services.d.ts']) {
    const relative = `node_modules/@earendil-works/pi-coding-agent/${hook}`;
    await put(`engine/pi/${relative}`, hook);
    files.push({ path: relative, after: sha256(hook), patches: [`runtime-factories/${hook}`] });
  }
  await put('engine/pi/rubato-pi-stage.json', JSON.stringify({ packageSha256: sha256('{}'), lockSha256: sha256('{}'), files, addedFiles: [], binShims: [] }));
  await writeShell(root, '1.0.0');
  const shellAsars = await hashInstalledAsars(root);
  const shell = { shellVersion: '1.0.0', shellCompatHash: sha256('shell'), shellAsars,
    verifyFastPatchManifest: (value, policy) => verifyFastPatchManifest(value, policy, keys) };
  const fetched = [];
  const start = () => openWindowsPatchSession(shell, env, async url => {
    const name = path.basename(url);
    fetched.push(name);
    const version = path.basename(path.dirname(url)).slice(1);
    return new Response(await readFile(path.join(root, version, name)));
  });
  let launch = await start();
  for (const sequence of [1, 2]) {
    const version = `1.0.${sequence}`;
    const resources = path.join(root, `resources-${sequence}`), output = path.join(root, version);
    await mkdir(resources);
    await mkdir(output);
    await put('bundle.json', JSON.stringify({ version, commit: `c${sequence}`, platform: 'win32', arch: 'x64' }));
    await packWindowsBundleV2(source, { outputDir: resources });
    await writeShell(resources, version);
    await signWindowsFastPatch({ resources, output, version, sequence, privateKey, trustedKeys: keys, shellHash: shell.shellCompatHash });
    const { prepare } = launch.fastPatch;
    fetched.length = 0;
    for (const name of ['app', 'server']) {
      const saved = shellAsars[name];
      shellAsars[name] = sha256('incompatible');
      assert.deepEqual(await prepare(version), { eligible: false, reason: 'shell-asar-changed' });
      assert.deepEqual(fetched.splice(0), [FAST_PATCH_FILE], 'mismatch stops before fetching any pack');
      shellAsars[name] = saved;
    }
    const patch = await prepare(version);
    assert.equal(patch.eligible, true, patch.reason);
    if (sequence === 2) assert.deepEqual(fetched, [FAST_PATCH_FILE, RUNTIME_FILE, 'rubato-app.tar.zst']);
    const began = performance.now();
    await patch.activate();
    const committed = performance.now();
    launch = await start();
    t.diagnostic(`Fixture ${version}: commit ${(committed - began).toFixed(1)} ms, resolve ${(performance.now() - committed).toFixed(1)} ms (excludes shell hashing)`);
    assert.equal(launch.fastPatch.effectiveVersion, version);
    assert.equal(launch.pending, true);
    assert.equal(unpack.planArchivedBundle({ env: { ...env, [unpack.BUNDLE_DIR_ENV]: launch.bundleDir }, resourcesPath: resources }).kind, 'none');
    if (sequence === 1) {
      launch.rendererReady();
      await launch.confirm(Promise.resolve());
    }
  }
  const rollback = await start();
  assert.equal(rollback.fastPatch.effectiveVersion, '1.0.1');
  assert.equal(rollback.pending, false);
  assert.equal(JSON.parse(await readFile(path.join(fastPatchDirectory(env), 'fast-patch-state.json'))).highestAcceptedSequence, 2);
});

test('health probe requires the supervised owner lock and a live bridge catalogue RPC', { timeout: 20_000 }, async t => {
  const { mkdir, realpath } = await import('node:fs/promises');
  const { serveProfile } = await import('../../pi-server/src/profile-server.mjs');
  const { verifyPatchEngine } = await import('../overlay/apps/desktop/src/rubato/RubatoEngineLifecycle.ts');
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'rb-rpc-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runtimeRoot = path.join(root, 'engine', 'pi');
  await mkdir(runtimeRoot, { recursive: true });
  const { RpcWorker } = await import('../../pi-server/src/rpc-worker.mjs');
  const cliPath = path.resolve(import.meta.dirname, '../../pi-server/test/fixtures/rpc.mjs');
  const host = await serveProfile({ agentDir: root, workerFactory: metadata => new RpcWorker(metadata, { cliPath }) });
  t.after(() => host.close());
  // A non-hosted profile exercises the real socket, owner pid + lock, bridge and catalogue without a Pi install.
  await writeFile(host.descriptorPath, JSON.stringify({ ...host.descriptor, runtimeRoot }));
  const paths = { agentDir: root, bundleDir: root, stateDir: root, bridgeModule: path.resolve(import.meta.dirname, '../src/bridge.mjs') };
  const config = { bridgeModule: paths.bridgeModule, descriptorPath: host.descriptorPath };
  const settings = path.join(root, 'settings.json');
  await writeFile(settings, JSON.stringify({ providerInstances: { rubato: { config } } }));
  const state = () => ({ pid: process.pid, status: 'running' });
  await verifyPatchEngine(paths, process.pid, state, settings, process.execPath, 10_000);
  await assert.rejects(verifyPatchEngine(paths, process.pid + 1, state, settings, process.execPath, 500));
  await writeFile(host.descriptorPath, JSON.stringify({ ...host.descriptor, runtimeRoot, socketPath: path.join(root, 'dead') }));
  await assert.rejects(verifyPatchEngine(paths, process.pid, state, settings, process.execPath, 2000));
});
