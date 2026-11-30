// Rubato: a new Android build without a store. The paired desktop offers the APK it built last
// (src/app/service.mjs android, android-apk); a newer version code is downloaded into the cache and
// opened in Android's installer, which asks the person. Only a build signed with the same key updates;
// JavaScript-only changes come over the air sooner (update-mobile.sh).
import { requireOptionalNativeModule } from "expo";
import type { EnvironmentId } from "@t3tools/contracts";

import { awaitPrepared, pairedEnvironmentIds, postRubato, rubatoAuthorization } from "../companions/rubatoHttp";

/** What the desktop says about its last build (service.mjs androidBuild). */
export interface AndroidBuild {
  readonly versionCode: number;
  readonly runtime: string | null;
  readonly sha256: string | null;
  readonly size: number;
  readonly builtAt: string | null;
}

export interface AndroidOffer {
  readonly environmentId: EnvironmentId;
  readonly build: AndroidBuild;
}

interface ApkInstaller {
  canInstall(): boolean;
  openInstallSetting(): void;
  install(fileUri: string): void;
}

const installer = requireOptionalNativeModule<ApkInstaller>("RubatoApkInstaller");

/** Whether `offered` is a newer build than the installed version code (expo-application nativeBuildVersion). */
export function isNewerBuild(installed: string | null, offered: AndroidBuild | null | undefined): offered is AndroidBuild {
  if (!offered || !Number.isInteger(offered.versionCode) || offered.size <= 0) return false;
  const current = Number(installed);
  return !Number.isFinite(current) || offered.versionCode > current;
}

/** The newest build any paired desktop offers that is newer than this app, or null. */
export async function findAndroidOffer(
  installed: string | null,
  ask: (environmentId: EnvironmentId) => Promise<AndroidBuild | null> = askDesktop,
  environments: readonly EnvironmentId[] = pairedEnvironmentIds(),
): Promise<AndroidOffer | null> {
  let best: AndroidOffer | null = null;
  for (const environmentId of environments) {
    const build = await ask(environmentId).catch(() => null);
    if (isNewerBuild(installed, build) && (!best || build.versionCode > best.build.versionCode))
      best = { environmentId, build };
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
  const prepared = await awaitPrepared(offer.environmentId, 20_000);
  if (!prepared) throw new Error("The desktop is not connected.");
  const url = `${prepared.httpBaseUrl.replace(/\/+$/, "")}/rubato/app/android-apk`;
  const access = await rubatoAuthorization(prepared, "GET", url);
  if (!access) throw new Error("This connection cannot download from the desktop.");
  const { File, Paths } = await import("expo-file-system");
  const target = new File(Paths.cache, "rubato-update.apk");
  const file = await File.downloadFileAsync(url, target, { headers: { ...access.headers }, idempotent: true });
  if (file.size !== offer.build.size) throw new Error("The download was incomplete.");
  installer.install(file.uri);
  return "installer";
}
