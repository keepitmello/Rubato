// The Android app a desktop hands its paired phones (service.mjs android, android-apk).
//
// A machine that builds Android itself (mobile/build-android.sh) leaves Rubato.apk and
// Rubato.json in ~/.rubato/t3-mobile-build. Every other desktop — no Android SDK, the packaged
// app — gets the APK the CI release built for its own version: `${base}/${tag}/Rubato.json` and
// `Rubato.apk` from the keepitmello/Rubato GitHub Release. The APK is kept only after its size and
// SHA-256 match what Rubato.json says; anything else is thrown away and never served (fail
// closed). The copy lives in `release/` beside the local build, so neither overwrites the other,
// and the phone gets whichever has the higher versionCode.
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, readFileSync, statSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const DEFAULT_RELEASE_BASE_URL = 'https://github.com/keepitmello/Rubato/releases/download';
/** How long one answer about the release's Rubato.json is reused before it is asked again. */
export const RELEASE_MANIFEST_TTL_MS = 10 * 60_000;
/** A release host that does not answer must not hold the next check: Rubato.json and the APK each get a limit. */
export const RELEASE_MANIFEST_TIMEOUT_MS = 15_000;
export const RELEASE_APK_TIMEOUT_MS = 15 * 60_000;
const SHA256 = /^[0-9a-f]{64}$/;

const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };

/** Rubato.json as the phone reads it (androidUpdate.ts AndroidBuild). */
const infoOf = (value, size) => ({ versionCode: value.versionCode, runtime: value.runtime ?? null,
  sha256: value.sha256 ?? null, size, builtAt: value.builtAt ?? null });

/** A build folder's APK, when it is still the one its Rubato.json describes; else null. */
export function readAndroidBuild(dir) {
  const value = readJson(path.join(dir, 'Rubato.json'));
  if (!value || !Number.isInteger(value.versionCode)) return null;
  const apk = path.join(dir, 'Rubato.apk');
  let size;
  try { size = statSync(apk).size; } catch { return null; }
  if (size !== value.size) return null;
  return { apk, info: infoOf(value, size) };
}

/** A release's Rubato.json, checked: what the download must match. Throws when it cannot be trusted. */
export function releaseManifest(value) {
  if (!value || typeof value !== 'object') throw new Error('Rubato.json is not an object');
  if (!Number.isInteger(value.versionCode) || value.versionCode <= 0) throw new Error('Rubato.json has no versionCode');
  if (!Number.isInteger(value.size) || value.size <= 0) throw new Error('Rubato.json has no size');
  if (typeof value.sha256 !== 'string' || !SHA256.test(value.sha256.toLowerCase())) throw new Error('Rubato.json has no sha256');
  return { ...infoOf(value, value.size), sha256: value.sha256.toLowerCase() };
}

async function fileSha256(file) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}

/**
 * @param {{ cacheDir: string, baseUrl?: string, tag?: string | null, fetch?: typeof globalThis.fetch,
 *   now?: () => number, log?: (line: string) => void, manifestTimeoutMs?: number, apkTimeoutMs?: number }} options
 */
export function androidReleaseSource({ cacheDir, baseUrl, tag, fetch = globalThis.fetch, now = Date.now,
  log = (line) => console.error(line), manifestTimeoutMs = RELEASE_MANIFEST_TIMEOUT_MS, apkTimeoutMs = RELEASE_APK_TIMEOUT_MS }) {
  const base = (baseUrl || DEFAULT_RELEASE_BASE_URL).replace(/\/+$/, '');
  let manifest = null; // { value, at }
  let refreshing = null;
  let verified = null; // { key, sha256 }

  /** The cached release APK, after its SHA-256 matched (checked once per file version). */
  async function cached() {
    const build = readAndroidBuild(cacheDir);
    if (!build || typeof build.info.sha256 !== 'string') return null;
    let stat;
    try { stat = statSync(build.apk); } catch { return null; }
    const key = `${stat.size}:${stat.mtimeMs}:${build.info.sha256}`;
    if (verified?.key !== key) {
      const sha256 = await fileSha256(build.apk).catch(() => null);
      verified = { key, sha256 };
    }
    return verified.sha256 === build.info.sha256 ? build : null;
  }

  async function fetchManifest() {
    if (manifest && now() - manifest.at < RELEASE_MANIFEST_TTL_MS) return manifest.value;
    const response = await fetch(`${base}/${tag}/Rubato.json`, { redirect: 'follow', signal: AbortSignal.timeout(manifestTimeoutMs) });
    if (response.status === 404) { manifest = { value: null, at: now() }; return null; }
    if (!response.ok) throw new Error(`release Rubato.json answered HTTP ${response.status}`);
    const value = releaseManifest(await response.json());
    manifest = { value, at: now() };
    return value;
  }

  async function download(expected) {
    await mkdir(cacheDir, { recursive: true, mode: 0o700 });
    const temporary = path.join(cacheDir, `.Rubato.apk.${randomUUID()}.tmp`);
    try {
      const response = await fetch(`${base}/${tag}/Rubato.apk`, { redirect: 'follow', signal: AbortSignal.timeout(apkTimeoutMs) });
      if (!response.ok || !response.body) throw new Error(`release Rubato.apk answered HTTP ${response.status}`);
      const hash = createHash('sha256');
      let bytes = 0;
      const counted = Readable.fromWeb(response.body).map((chunk) => {
        bytes += chunk.length;
        if (bytes > expected.size) throw new Error(`release Rubato.apk is larger than the ${expected.size} bytes Rubato.json says`);
        hash.update(chunk);
        return chunk;
      });
      await pipeline(counted, createWriteStream(temporary, { mode: 0o600 }));
      if (bytes !== expected.size) throw new Error(`release Rubato.apk has ${bytes} bytes; Rubato.json says ${expected.size}`);
      const sha256 = hash.digest('hex');
      if (sha256 !== expected.sha256) throw new Error(`release Rubato.apk SHA-256 ${sha256} does not match Rubato.json ${expected.sha256}`);
      // Rubato.json goes first and comes back last: a stop in between leaves no pair to serve.
      await rm(path.join(cacheDir, 'Rubato.json'), { force: true });
      await rename(temporary, path.join(cacheDir, 'Rubato.apk'));
      const json = path.join(cacheDir, `.Rubato.json.${randomUUID()}.tmp`);
      await writeFile(json, `${JSON.stringify({ ...expected, tag }, null, 2)}\n`, { mode: 0o600 });
      await rename(json, path.join(cacheDir, 'Rubato.json'));
    } finally {
      await rm(temporary, { force: true });
    }
  }

  /**
   * Brings the cache up to the release when the release is newer than `newerThan` (the local
   * build's versionCode) and than the cache. One refresh at a time; a failure is logged and leaves
   * the cache as it was.
   */
  function refresh({ newerThan = -1 } = {}) {
    if (!tag) return Promise.resolve(null);
    refreshing ??= (async () => {
      try {
        const expected = await fetchManifest();
        if (!expected || expected.versionCode <= newerThan) return null;
        const have = await cached();
        if (have && have.info.versionCode >= expected.versionCode) return have;
        await download(expected);
        return await cached();
      } catch (error) {
        log(`rubato android release ${tag}: ${error instanceof Error ? error.message : String(error)}`);
        return null;
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  }

  return { cached, refresh, tag: tag ?? null, base };
}
