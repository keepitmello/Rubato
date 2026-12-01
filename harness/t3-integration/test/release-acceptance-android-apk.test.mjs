// Independent acceptance (intent rubato-desktop-releases rev 2, verifier): a paired Android phone
// gets the signed APK of this desktop's GitHub Release through /rubato/app/android and
// /rubato/app/android-apk, on a desktop with no Android SDK. Seams as runtime-owner named them:
// createAppService({ releaseBaseUrl, releaseTag, fetch }), env RUBATO_RELEASE_BASE_URL and
// RUBATO_ANDROID_RELEASE_TAG (default v<bundle.json version>), files `${base}/${tag}/Rubato.json`
// then `Rubato.apk`, cached under the build dir. The release here is a local HTTP server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAppService, handleAppRequest } from '../src/app/service.mjs';

const TAG = 'v0.1.1';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const APK_URL = 'http://mac:3773/rubato/app/android-apk';

function release({ versionCode = 29_000_000, runtime = 'rt-release', apk = randomBytes(64 * 1024) } = {}) {
  return { apk, json: { versionCode, runtime, sha256: sha256(apk), size: apk.length, builtAt: '2026-12-01T00:00:00.000Z' } };
}

/** A GitHub Release download host: `/dl/<tag>/Rubato.json|Rubato.apk`. `serve` may be changed mid-test. */
async function releaseHost(t, initial, { hang = false } = {}) {
  const host = { serve: initial, hits: [], sockets: new Set() };
  const server = createServer((request, response) => {
    host.hits.push(request.url);
    if (hang) return; // accepts and never answers
    const match = /^\/dl\/([^/]+)\/(Rubato\.json|Rubato\.apk)$/.exec(request.url ?? '');
    const current = host.serve;
    if (!match || !current || match[1] !== (current.tag ?? TAG)) { response.writeHead(404).end('Not Found'); return; }
    if (match[2] === 'Rubato.json') {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(current.json));
      return;
    }
    const bytes = current.apkServed ?? current.apk;
    response.writeHead(200, { 'content-type': 'application/vnd.android.package-archive', 'content-length': String(bytes.length) }).end(bytes);
  });
  server.on('connection', (socket) => { host.sockets.add(socket); socket.on('close', () => host.sockets.delete(socket)); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  host.base = `http://127.0.0.1:${server.address().port}/dl`;
  host.close = () => new Promise((resolve) => { for (const socket of host.sockets) socket.destroy(); server.close(() => resolve()); });
  t.after(() => host.close());
  host.count = (name) => host.hits.filter((url) => url?.endsWith(`/${name}`)).length;
  return host;
}

function fixture(t) {
  const home = mkdtempSync(path.join(tmpdir(), 'rb-accept-android-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const buildDir = path.join(home, '.rubato', 't3-mobile-build');
  // A packaged app's bundle, so the release tag can come from its version.
  const bundle = path.join(home, 'Rubato.app-Resources', 'rubato');
  mkdirSync(bundle, { recursive: true });
  writeFileSync(path.join(bundle, 'bundle.json'), JSON.stringify({ version: TAG.slice(1), commit: 'c0ffee', t3Commit: 'abc',
    platform: process.platform, arch: process.arch, builtAt: '2026-12-01T00:00:00.000Z' }));
  return { home, buildDir, bundle };
}

function service(f, host, extra = {}) {
  const base = host?.base ?? 'http://127.0.0.1:9/dl';
  return createAppService({
    env: { ...process.env, HOME: f.home, RUBATO_BUNDLE_DIR: f.bundle, RUBATO_RELEASE_BASE_URL: base, RUBATO_ANDROID_RELEASE_TAG: TAG, ...extra.env },
    releaseBaseUrl: base, releaseTag: TAG, ...extra.options,
  });
}

function localBuild(f, { versionCode, bytes = Buffer.from('LOCAL-APK-BYTES') }) {
  mkdirSync(f.buildDir, { recursive: true });
  writeFileSync(path.join(f.buildDir, 'Rubato.apk'), bytes);
  const info = { versionCode, runtime: 'rt-local', sha256: sha256(bytes), size: bytes.length, builtAt: '2026-11-30T00:00:00.000Z' };
  writeFileSync(path.join(f.buildDir, 'Rubato.json'), JSON.stringify(info));
  return { bytes, info };
}

async function offered(svc) {
  const answer = await svc.handle('android');
  assert.ok(answer && typeof answer === 'object' && 'android' in answer, `android answer keeps its { android } shape: ${JSON.stringify(answer)}`);
  return answer.android;
}

async function download(svc) {
  const response = await handleAppRequest(svc, new Request(APK_URL));
  return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()), headers: response.headers };
}

function filesUnder(dir) {
  const out = [];
  const walk = (d) => { let entries = []; try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out.push(p); } };
  walk(dir);
  return out;
}

test('a desktop with no local Android build offers the release APK and serves exactly its verified bytes', async (t) => {
  const f = fixture(t);
  const r = release();
  const host = await releaseHost(t, r);
  const svc = service(f, host);
  const info = await offered(svc);
  assert.ok(info, 'the release build is offered when no local build exists');
  // androidUpdate.ts reads these fields; a release build must look like a local one.
  for (const key of ['versionCode', 'runtime', 'sha256', 'size', 'builtAt']) assert.deepEqual(info[key], r.json[key], `android.${key}`);
  const got = await download(svc);
  assert.equal(got.status, 200);
  assert.equal(got.headers.get('content-type'), 'application/vnd.android.package-archive');
  assert.equal(got.headers.get('content-length'), String(r.apk.length));
  assert.equal(sha256(got.bytes), r.json.sha256, 'served bytes are the release APK');
  assert.ok(host.count('Rubato.json') >= 1 && host.count('Rubato.apk') >= 1, `fetched ${TAG}/Rubato.json and Rubato.apk: ${host.hits}`);
  // Cached on this desktop under the build dir, not somewhere else in HOME.
  const cached = filesUnder(f.buildDir).filter((file) => sha256(readFileSync(file)) === r.json.sha256);
  assert.ok(cached.length >= 1, `the verified APK is cached under ${f.buildDir}`);
});

test('the cached release APK is downloaded once and still served when GitHub is unreachable', async (t) => {
  const f = fixture(t);
  const r = release();
  const host = await releaseHost(t, r);
  const svc = service(f, host);
  assert.ok(await offered(svc));
  for (let i = 0; i < 3; i += 1) assert.equal((await download(svc)).status, 200);
  assert.equal(host.count('Rubato.apk'), 1, `APK fetched once, then cached: ${host.hits}`);
  await host.close();
  // A fresh service (the app restarted) with the release host gone.
  const offline = service(f, host);
  const info = await offered(offline);
  assert.equal(info?.versionCode, r.json.versionCode, 'the cached release build is still offered offline');
  const got = await download(offline);
  assert.equal(got.status, 200);
  assert.equal(sha256(got.bytes), r.json.sha256);
});

test('a tampered release APK is never served, offered or left in the cache (fail closed)', async (t) => {
  const f = fixture(t);
  const r = release();
  const tampered = Buffer.from(r.apk); tampered[100] ^= 0xff; // same size, different hash
  const host = await releaseHost(t, { ...r, apkServed: tampered });
  const svc = service(f, host);
  await offered(svc); // may or may not offer before downloading; what matters is below
  const got = await download(svc);
  assert.ok(host.count('Rubato.apk') >= 1, `the release APK was actually fetched and checked: ${host.hits}`);
  assert.notEqual(got.status, 200, 'a hash mismatch is refused, not streamed');
  assert.notEqual(sha256(got.bytes), sha256(tampered), 'no tampered byte stream reaches the phone');
  assert.equal(await offered(svc), null, 'after a failed verification the release is not offered');
  for (const file of filesUnder(f.buildDir))
    assert.notEqual(sha256(readFileSync(file)), sha256(tampered), `tampered bytes left on disk: ${file}`);
});

test('a release whose APK size or metadata does not match is not offered', async (t) => {
  const f = fixture(t);
  const r = release();
  const longer = Buffer.concat([r.apk, Buffer.from('EXTRA')]);
  const host = await releaseHost(t, { ...r, apkServed: longer });
  const svc = service(f, host);
  await offered(svc);
  assert.ok(host.count('Rubato.json') >= 1, `the release was actually consulted: ${host.hits}`);
  assert.notEqual((await download(svc)).status, 200, 'an APK longer than Rubato.json says is refused');
  assert.equal(await offered(svc), null);

  const g = fixture(t);
  const noHash = release();
  delete noHash.json.sha256;
  const host2 = await releaseHost(t, noHash);
  const svc2 = service(g, host2);
  assert.equal(await offered(svc2), null, 'a Rubato.json without sha256 cannot be verified and is not offered');
  assert.ok(host2.count('Rubato.json') >= 1, `the release was actually consulted: ${host2.hits}`);
  assert.notEqual((await download(svc2)).status, 200);
});

test('a local build with a higher versionCode wins and the release APK is not downloaded', async (t) => {
  const f = fixture(t);
  const r = release({ versionCode: 29_000_000 });
  const local = localBuild(f, { versionCode: 30_000_000 });
  const host = await releaseHost(t, r);
  const svc = service(f, host);
  assert.deepEqual(await offered(svc), local.info);
  assert.ok(host.count('Rubato.json') >= 1, `the release was compared, not ignored: ${host.hits}`);
  const got = await download(svc);
  assert.equal(got.status, 200);
  assert.deepEqual(got.bytes, local.bytes);
  assert.equal(host.count('Rubato.apk'), 0, 'no release APK download when the local build is newer');
});

test('a release newer than the local build replaces it', async (t) => {
  const f = fixture(t);
  localBuild(f, { versionCode: 28_000_000 });
  const r = release({ versionCode: 29_000_000 });
  const host = await releaseHost(t, r);
  const svc = service(f, host);
  assert.equal((await offered(svc))?.versionCode, r.json.versionCode);
  assert.equal(sha256((await download(svc)).bytes), r.json.sha256);
});

test('offline: no release, no throw; a local build is still served', async (t) => {
  const f = fixture(t);
  const svc = service(f, null); // port 9: connection refused
  assert.equal(await offered(svc), null);
  const none = await download(svc);
  assert.equal(none.status, 404);
  assert.equal(JSON.parse(none.bytes.toString()).error.code, 'no-android-build');
  const local = localBuild(f, { versionCode: 30_000_000 });
  const again = service(f, null);
  assert.deepEqual(await offered(again), local.info);
  assert.deepEqual((await download(again)).bytes, local.bytes);
});

test('a release host that never answers does not hang the phone\'s update check', { timeout: 60_000 }, async (t) => {
  const f = fixture(t);
  const host = await releaseHost(t, release(), { hang: true });
  const svc = service(f, host);
  const started = Date.now();
  const info = await offered(svc);
  assert.equal(info, null);
  assert.ok(host.hits.length >= 1, 'the release host was actually asked');
  assert.ok(Date.now() - started < 30_000, `android answered after ${Date.now() - started} ms`);
});

test('the release tag defaults to v<bundle.json version>', async (t) => {
  const f = fixture(t);
  const r = release();
  const host = await releaseHost(t, r);
  const svc = createAppService({ env: { ...process.env, HOME: f.home, RUBATO_BUNDLE_DIR: f.bundle, RUBATO_RELEASE_BASE_URL: host.base } });
  assert.equal((await offered(svc))?.versionCode, r.json.versionCode);
  assert.ok(host.hits.some((url) => url === `/dl/${TAG}/Rubato.json`), `asked for ${TAG}: ${host.hits}`);
});

test('a packaged desktop asks keepitmello/Rubato GitHub Releases by default', async (t) => {
  const f = fixture(t);
  const asked = [];
  const fetch = async (url) => { asked.push(String(url)); return new Response('Not Found', { status: 404 }); };
  const env = { ...process.env, HOME: f.home, RUBATO_BUNDLE_DIR: f.bundle };
  delete env.RUBATO_RELEASE_BASE_URL; delete env.RUBATO_ANDROID_RELEASE_TAG;
  const svc = createAppService({ env, fetch });
  assert.equal(await offered(svc), null);
  assert.ok(asked.some((url) => url === `https://github.com/keepitmello/Rubato/releases/download/${TAG}/Rubato.json`),
    `default release URL: ${asked.join(', ') || '(no request)'}`);
});

test('developer source mode without a release override never reaches the network', async (t) => {
  const f = fixture(t);
  const asked = [];
  const fetch = async (url) => { asked.push(String(url)); return new Response('Not Found', { status: 404 }); };
  const env = { ...process.env, HOME: f.home };
  for (const key of ['RUBATO_BUNDLE_DIR', 'RUBATO_RELEASE_BASE_URL', 'RUBATO_ANDROID_RELEASE_TAG']) delete env[key];
  const svc = createAppService({ env, fetch });
  assert.equal(await offered(svc), null);
  assert.deepEqual(asked, []);
});
