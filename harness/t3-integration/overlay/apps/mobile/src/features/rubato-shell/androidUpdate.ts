// Rubato: automatic Android APK updates without a store. Checks both Rubato's GitHub Releases
// (Rubato.json / Rubato.apk) and any paired desktop (/rubato/app/android, for newer local builds),
// downloads a newer build into the app cache with size + SHA-256 verification, and hands it to
// Android's package installer. Only a build signed with the same key updates; JavaScript-only
// changes still go out over the air sooner (update-mobile.sh).
import { requireOptionalNativeModule } from "expo";
import type { EnvironmentId } from "@t3tools/contracts";

import { awaitPrepared, pairedEnvironmentIds, postRubato, rubatoAuthorization } from "../companions/rubatoHttp";
import { RUBATO_RELEASES_URL } from "./rubatoReleaseCheck";

export const RUBATO_ANDROID_RELEASE_MANIFEST_URL = `${RUBATO_RELEASES_URL}/latest/download/Rubato.json`;
export const RUBATO_ANDROID_RELEASE_APK_URL = `${RUBATO_RELEASES_URL}/latest/download/Rubato.apk`;
const RELEASE_MANIFEST_TIMEOUT_MS = 15_000;
const SHA256_HEX = /^[0-9a-f]{64}$/i;
const EXACT_RELEASE_MANIFEST_URL = /^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\/[^/]+\/Rubato\.json$/;
const APK_CACHE_PREFIX = "rubato-update-";

/** What GitHub Releases or a paired desktop says about an Android APK build. */
export interface AndroidBuild {
  readonly versionCode: number;
  readonly runtime: string | null;
  readonly sha256: string | null;
  readonly size: number;
  readonly builtAt: string | null;
}

export type AndroidOffer =
  | {
      readonly source: "github";
      readonly downloadUrl: string;
      readonly build: AndroidBuild;
    }
  | {
      readonly source: "desktop";
      readonly environmentId: EnvironmentId;
      readonly build: AndroidBuild;
    };

export interface DownloadedAndroidUpdate {
  readonly offer: AndroidOffer;
  readonly fileUri: string;
  readonly cached: boolean;
}

export interface FindAndroidOfferOptions {
  readonly askDesktop?: (environmentId: EnvironmentId) => Promise<AndroidBuild | null>;
  readonly fetchRelease?: () => Promise<AndroidOffer | null>;
  readonly environments?: readonly EnvironmentId[];
}

interface ApkInstaller {
  canInstall(): boolean;
  openInstallSetting(): void;
  install(fileUri: string): void;
}

const installer = requireOptionalNativeModule<ApkInstaller>("RubatoApkInstaller");

/** Whether this binary includes the native APK installer bridge (false on iOS or pre-installer builds). */
export function hasAndroidInstaller(): boolean {
  return installer !== null;
}

/** Whether Android currently allows this app to launch the system package installer. */
export function canInstallAndroidUpdate(): boolean {
  return installer?.canInstall() ?? false;
}

/** Opens Android's per-app "Install unknown apps" settings screen for Rubato. */
export function openAndroidInstallSetting(): void {
  installer?.openInstallSetting();
}

/** Validates a Rubato.json payload. Release manifests require a SHA-256 digest (fail closed). */
export function parseAndroidBuild(value: unknown, { requireSha256 = false } = {}): AndroidBuild | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (typeof record.versionCode !== "number" || !Number.isInteger(record.versionCode) || record.versionCode <= 0)
    return null;
  if (typeof record.size !== "number" || !Number.isInteger(record.size) || record.size <= 0) return null;
  const sha256 = typeof record.sha256 === "string" && SHA256_HEX.test(record.sha256)
    ? record.sha256.toLowerCase()
    : null;
  if (requireSha256 && !sha256) return null;
  return {
    versionCode: record.versionCode,
    runtime: typeof record.runtime === "string" ? record.runtime : null,
    sha256,
    size: record.size,
    builtAt: typeof record.builtAt === "string" ? record.builtAt : null,
  };
}

/** Whether `offered` is a newer build than the installed version code (expo-application nativeBuildVersion). */
export function isNewerBuild(installed: string | null, offered: AndroidBuild | null | undefined): offered is AndroidBuild {
  if (!offered || !Number.isInteger(offered.versionCode) || offered.size <= 0) return false;
  const current = Number(installed);
  return !Number.isFinite(current) || offered.versionCode > current;
}

/** Checks Rubato's latest GitHub Release for a signed Android APK manifest (Rubato.json). */
export async function fetchGithubAndroidOffer(
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<AndroidOffer | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RELEASE_MANIFEST_TIMEOUT_MS);
  try {
    const response = await fetchImpl(RUBATO_ANDROID_RELEASE_MANIFEST_URL, {
      redirect: "follow",
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Release manifest answered HTTP ${response.status}`);
    const build = parseAndroidBuild(await response.json(), { requireSha256: true });
    if (!build) return null;
    const downloadUrl = EXACT_RELEASE_MANIFEST_URL.test(response.url)
      ? response.url.replace(/\/Rubato\.json$/, "/Rubato.apk")
      : RUBATO_ANDROID_RELEASE_APK_URL;
    return { source: "github", downloadUrl, build };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The newest build offered by GitHub Releases or any paired desktop that is newer than this app,
 * or null. When both offer the same versionCode, GitHub wins so the phone downloads directly
 * without relaying through the desktop; a newer local desktop build (higher versionCode) still wins.
 */
export async function findAndroidOffer(
  installed: string | null,
  options: FindAndroidOfferOptions = {},
): Promise<AndroidOffer | null> {
  // The system installer reads the cached APK; it does not own or remove our copy.
  // Once that build is actually running, the APK is no longer needed for installation retries.
  if (installed && /^[1-9]\d*$/.test(installed)) {
    try {
      const { File, Paths } = await import("expo-file-system");
      safeDelete(new File(Paths.cache, `${APK_CACHE_PREFIX}${installed}.apk`));
    } catch {
      // A cache cleanup failure must not interfere with finding the next update.
    }
  }
  const ask = options.askDesktop ?? askDesktop;
  const fetchRelease = options.fetchRelease ?? fetchGithubAndroidOffer;
  const environments = options.environments ?? pairedEnvironmentIds();

  const [releaseOffer, ...desktopOffers] = await Promise.all([
    fetchRelease().catch(() => null),
    ...environments.map(async (environmentId): Promise<AndroidOffer | null> => {
      const build = await ask(environmentId).catch(() => null);
      return build ? { source: "desktop", environmentId, build } : null;
    }),
  ]);

  let best: AndroidOffer | null = null;
  for (const candidate of [releaseOffer, ...desktopOffers]) {
    if (!candidate || !isNewerBuild(installed, candidate.build)) continue;
    if (!best || candidate.build.versionCode > best.build.versionCode) {
      best = candidate;
    }
  }
  return best;
}

async function askDesktop(environmentId: EnvironmentId): Promise<AndroidBuild | null> {
  const answer = await postRubato<{ android: AndroidBuild | null }>(environmentId, "/rubato/app", "android", {}, {
    waitForConnectionMs: 20_000,
  });
  return answer.android ?? null;
}

export type AndroidInstallResult = "installer" | "needs-permission" | "unavailable";

async function verifyFile(
  file: { readonly exists: boolean; readonly size: number; digest(algorithm: "SHA-256"): Promise<string> },
  build: AndroidBuild,
): Promise<boolean> {
  if (!file.exists || file.size !== build.size) return false;
  if (build.sha256) {
    const actual = (await file.digest("SHA-256")).toLowerCase();
    if (actual !== build.sha256.toLowerCase()) return false;
  }
  return true;
}

function safeDelete(file: { readonly exists: boolean; delete(): void }): void {
  try {
    if (file.exists) file.delete();
  } catch {
    // Best-effort cleanup of stale or partial cache files.
  }
}

async function resolveDownloadRequest(
  offer: AndroidOffer,
): Promise<{ readonly url: string; readonly headers?: Record<string, string> }> {
  if (offer.source === "github") {
    return { url: offer.downloadUrl };
  }
  const prepared = await awaitPrepared(offer.environmentId, 20_000);
  if (!prepared) throw new Error("The desktop is not connected.");
  const url = `${prepared.httpBaseUrl.replace(/\/+$/, "")}/rubato/app/android-apk`;
  const access = await rubatoAuthorization(prepared, "GET", url);
  if (!access) throw new Error("This connection cannot download from the desktop.");
  return { url, headers: { ...access.headers } };
}

/**
 * Downloads the offered APK into the app cache (reusing an already-verified copy for the same
 * versionCode), verifies size and SHA-256 before moving it into place, and cleans older cached APKs.
 */
export async function downloadAndroidOffer(offer: AndroidOffer): Promise<DownloadedAndroidUpdate> {
  const { File, Paths } = await import("expo-file-system");
  const targetName = `${APK_CACHE_PREFIX}${offer.build.versionCode}.apk`;
  const partName = `${targetName}.part`;
  const target = new File(Paths.cache, targetName);

  if (await verifyFile(target, offer.build)) {
    return { offer, fileUri: target.uri, cached: true };
  }
  safeDelete(target);

  const { url, headers } = await resolveDownloadRequest(offer);
  const part = new File(Paths.cache, partName);
  safeDelete(part);

  try {
    const downloaded = await File.downloadFileAsync(url, part, {
      ...(headers ? { headers } : {}),
      idempotent: true,
    });
    if (downloaded.size !== offer.build.size) {
      throw new Error("The download was incomplete.");
    }
    if (offer.build.sha256) {
      const actual = (await downloaded.digest("SHA-256")).toLowerCase();
      if (actual !== offer.build.sha256.toLowerCase()) {
        throw new Error("The downloaded update failed integrity verification.");
      }
    }
    safeDelete(target);
    await downloaded.move(target);
  } catch (error) {
    safeDelete(part);
    throw error;
  }

  // Remove older cached APK files so repeated updates do not accumulate in cache.
  try {
    for (const entry of Paths.cache.list()) {
      const name = entry.uri.split("/").pop() ?? "";
      if (name.startsWith(APK_CACHE_PREFIX) && name !== targetName) {
        entry.delete();
      }
    }
  } catch {
    // Cache listing is best-effort cleanup.
  }

  return { offer, fileUri: target.uri, cached: false };
}

/** Opens Android's installer for an already-downloaded APK, or the install-permission setting. */
export function launchAndroidInstaller(fileUri: string): AndroidInstallResult {
  if (!installer) return "unavailable";
  if (!installer.canInstall()) {
    installer.openInstallSetting();
    return "needs-permission";
  }
  installer.install(fileUri);
  return "installer";
}

/**
 * Downloads the offered APK from its desktop into the cache and opens the installer. Without the
 * per-app install switch it opens that setting instead; the person comes back and asks again.
 */
export async function installAndroidOffer(offer: AndroidOffer): Promise<AndroidInstallResult> {
  if (!installer) return "unavailable";
  if (!installer.canInstall()) {
    installer.openInstallSetting();
    return "needs-permission";
  }
  const ready = await downloadAndroidOffer(offer);
  return launchAndroidInstaller(ready.fileUri);
}
