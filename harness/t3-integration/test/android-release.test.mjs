// A desktop without an Android SDK (the packaged app) hands its paired phones the APK its own
// release carries: fetched, size- and SHA-256-checked, cached, and served through the same two
// routes the phone already uses (androidUpdate.ts). A local build with a higher versionCode wins.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAppService, handleAppRequest } from '../src/app/service.mjs';
import { releaseManifest } from '../src/app/android-release.mjs';

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

function fixture(t, { bundleVersion = '0.1.1' } = {}) {
  const home = mkdtempSync(path.join(tmpdir(), 'rb-android-release-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  let bundleDir = null;
  if (bundleVersion) {
    bundleDir = path.join(home, 'Rubato.app', 'Resources', 'rubato');
    mkdirSync(bundleDir, { recursive: true });
    writeFileSync(path.join(bundleDir, 'bundle.json'), JSON.stringify({ version: bundleVersion, commit: 'c0ffee1234567', t3Commit: '59651c1761f6', builtAt: '2026-12-01T00:00:00Z' }));
  }
  const buildDir = path.join(home, '.rubato', 't3-mobile-build');
  return { home, bundleDir, buildDir };
}

function localBuild(dir, versionCode, bytes) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'Rubato.apk'), bytes);
  writeFileSync(path.join(dir, 'Rubato.json'), JSON.stringify({ versionCode, runtime: 'r1', sha256: sha(bytes), size: bytes.length, builtAt: 'local' }));
}

/** A GitHub Releases stand-in: /<tag>/Rubato.json and /<tag>/Rubato.apk. */
async function releaseServer(t, { tag = 'v0.1.1', versionCode = 500, apk = Buffer.from('release-apk-bytes'), json } = {}) {
  const requests = [];
  const manifest = json ?? { versionCode, runtime: 'r2', sha256: sha(apk), size: apk.length, builtAt: 'ci' };
  const server = createServer((request, response) => {
    requests.push(request.url);
    if (request.url === `/${tag}/Rubato.json`) { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify(manifest)); return; }
    if (request.url === `/${tag}/Rubato.apk`) { response.end(apk); return; }
    response.statusCode = 404; response.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { base: `http://127.0.0.1:${server.address().port}`, requests, manifest, apk };
}

const service = (f, extra = {}) => createAppService({
  env: { HOME: f.home, RUBATO_ANDROID_BUILD_DIR: f.buildDir }, bundleDir: f.bundleDir, ...extra });

test('the packaged app serves its own release APK when this machine has no Android build', async (t) => {
  const f = fixture(t);
  const release = await releaseServer(t);
  const app = service(f, { releaseBaseUrl: release.base });
  const { android } = await app.handle('android');
  assert.deepEqual(android, { versionCode: 500, runtime: 'r2', sha256: sha(release.apk), size: release.apk.length, builtAt: 'ci' });
  assert.deepEqual(release.requests, ['/v0.1.1/Rubato.json', '/v0.1.1/Rubato.apk'], 'the release matching bundle.json is asked');
  const response = await handleAppRequest(app, new Request('http://mac:3773/rubato/app/android-apk'));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/vnd.android.package-archive');
  assert.equal(response.headers.get('content-length'), String(release.apk.length));
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), release.apk);
  // The copy sits beside a local build, not over it.
  assert.ok(existsSync(path.join(f.buildDir, 'release', 'Rubato.apk')));
  assert.equal(existsSync(path.join(f.buildDir, 'Rubato.apk')), false);
  // Asked again: served from the cache, the release's Rubato.json reused.
  await app.handle('android');
  assert.deepEqual(release.requests, ['/v0.1.1/Rubato.json', '/v0.1.1/Rubato.apk']);
});

test('a local build with a higher versionCode wins, and the release APK is not downloaded', async (t) => {
  const f = fixture(t);
  const local = Buffer.from('local-apk');
  localBuild(f.buildDir, 900, local);
  const release = await releaseServer(t, { versionCode: 500 });
  const app = service(f, { releaseBaseUrl: release.base });
  assert.equal((await app.handle('android')).android.versionCode, 900);
  assert.deepEqual(release.requests, ['/v0.1.1/Rubato.json']);
  const response = await handleAppRequest(app, new Request('http://mac/rubato/app/android-apk'));
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), local);
});

test('a release newer than the local build replaces it for the phone', async (t) => {
  const f = fixture(t);
  localBuild(f.buildDir, 100, Buffer.from('old-local'));
  const release = await releaseServer(t, { versionCode: 500 });
  const app = service(f, { releaseBaseUrl: release.base });
  assert.equal((await app.handle('android')).android.versionCode, 500);
  const response = await handleAppRequest(app, new Request('http://mac/rubato/app/android-apk'));
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), release.apk);
  assert.equal(readFileSync(path.join(f.buildDir, 'Rubato.apk'), 'utf8'), 'old-local', 'the local build is left as it was');
});

test('an APK whose SHA-256 does not match is never cached or served', async (t) => {
  const f = fixture(t);
  const apk = Buffer.from('tampered-apk');
  const release = await releaseServer(t, { apk, json: { versionCode: 500, sha256: sha(Buffer.from('the-real-apk')), size: apk.length } });
  const app = service(f, { releaseBaseUrl: release.base });
  assert.deepEqual(await app.handle('android'), { android: null });
  assert.equal(existsSync(path.join(f.buildDir, 'release', 'Rubato.apk')), false);
  assert.deepEqual((await import('node:fs')).readdirSync(path.join(f.buildDir, 'release')), [], 'no partial download left');
  const response = await handleAppRequest(app, new Request('http://mac/rubato/app/android-apk'));
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error.code, 'no-android-build');
});

test('a size mismatch or a Rubato.json without sha256 fails closed', async (t) => {
  const f = fixture(t);
  const apk = Buffer.from('apk-longer-than-promised');
  const longer = await releaseServer(t, { apk, json: { versionCode: 500, sha256: sha(apk), size: 4 } });
  assert.deepEqual(await service(f, { releaseBaseUrl: longer.base }).handle('android'), { android: null });
  const f2 = fixture(t);
  const unsigned = await releaseServer(t, { json: { versionCode: 500, size: 10 } });
  assert.deepEqual(await service(f2, { releaseBaseUrl: unsigned.base }).handle('android'), { android: null });
  assert.deepEqual(unsigned.requests, ['/v0.1.1/Rubato.json'], 'nothing is downloaded against an unverifiable manifest');
  assert.throws(() => releaseManifest({ versionCode: 1, size: 1, sha256: 'xyz' }), /sha256/);
});

test('a cached APK changed on disk afterwards is not served', async (t) => {
  const f = fixture(t);
  const release = await releaseServer(t);
  const app = service(f, { releaseBaseUrl: release.base });
  assert.equal((await app.handle('android')).android.versionCode, 500);
  const cached = path.join(f.buildDir, 'release', 'Rubato.apk');
  const bytes = readFileSync(cached);
  bytes[0] ^= 0xff;
  writeFileSync(cached, bytes);
  const fresh = service(f, { releaseBaseUrl: release.base, fetch: async () => { throw new Error('offline'); } });
  assert.deepEqual(await fresh.handle('android'), { android: null });
});

test('the phone is not held past its own limit: a slow release answers with what is cached, and arrives for the next check', async (t) => {
  const f = fixture(t);
  const release = await releaseServer(t);
  const app = createAppService({ env: { HOME: f.home, RUBATO_ANDROID_BUILD_DIR: f.buildDir }, bundleDir: f.bundleDir, releaseBaseUrl: release.base,
    releaseWaitMs: 1, fetch: async (url, init) => { await new Promise((r) => setTimeout(r, 50)); return fetch(url, init); } });
  assert.deepEqual(await app.handle('android'), { android: null });
  for (let i = 0; i < 50 && !existsSync(path.join(f.buildDir, 'release', 'Rubato.json')); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal((await app.handle('android')).android.versionCode, 500);
});

test('a checkout without a bundle or a named release tag never asks GitHub', async (t) => {
  const f = fixture(t, { bundleVersion: null });
  let asked = 0;
  const app = service(f, { fetch: async () => { asked++; throw new Error('no'); } });
  assert.deepEqual(await app.handle('android'), { android: null });
  assert.equal(asked, 0);
});

test('RUBATO_RELEASE_BASE_URL and RUBATO_ANDROID_RELEASE_TAG choose the release', async (t) => {
  const f = fixture(t, { bundleVersion: null });
  const release = await releaseServer(t, { tag: 'v9.9.9' });
  const app = createAppService({ env: { HOME: f.home, RUBATO_ANDROID_BUILD_DIR: f.buildDir, RUBATO_RELEASE_BASE_URL: release.base, RUBATO_ANDROID_RELEASE_TAG: 'v9.9.9' },
    bundleDir: null });
  assert.equal((await app.handle('android')).android.versionCode, 500);
  assert.equal(release.requests[0], '/v9.9.9/Rubato.json');
});

test('the packaged app reports its release version from bundle.json, with no git', async (t) => {
  const f = fixture(t);
  const version = await createAppService({ env: { HOME: f.home }, bundleDir: f.bundleDir, root: path.join(f.home, 'no-checkout') }).handle('version');
  assert.equal(version.release, '0.1.1');
  assert.equal(version.revision, 'c0ffee1234567');
  assert.equal(version.short, 'c0ffee123');
  assert.equal(version.t3, '59651c176');
  assert.equal(version.localChanges, 0);
});

test('the packaged app refuses the checkout updater instead of starting a runner that is not there', async (t) => {
  const f = fixture(t);
  let ran = false;
  const marker = path.join(f.home, 'runner-ran');
  const app = createAppService({ env: { HOME: f.home }, bundleDir: f.bundleDir, runner: ['/bin/sh', '-c', `touch '${marker}'`],
    checkForUpdate: async () => { ran = true; return { available: false }; } });
  await assert.rejects(app.handle('check'), (error) => error.status === 409 && error.code === 'packaged-app');
  await assert.rejects(app.handle('restart-now'), (error) => error.status === 409 && error.code === 'not-running');
  // The packaged status also names the release and the app updater's live state (none while the app is not running).
  assert.deepEqual(await app.handle('restart-status'), { busy: false, job: null, result: null, log: null, release: '0.1.1', updater: null });
  // A packaged restart is a request the app itself takes (remote-restart.test.mjs), not the checkout runner.
  const started = await app.handle('restart');
  assert.equal(typeof started.token, 'string');
  assert.ok(existsSync(path.join(f.home, '.rubato-pi', 'app-restart', 'request.json')));
  assert.equal(ran, false);
  assert.equal(existsSync(marker), false);
});
