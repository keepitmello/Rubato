// Rubato: "Check for updates" on a paired computer asks Rubato's releases, not T3's
// (environmentUpdateCheck.ts, mobile/shell-edits.mjs). The answer is the version that computer's
// desktop updater would install: its platform's feed file on the newest release. A release whose
// feed for that platform is not uploaded yet offers nothing, since the desktop could not install it.
import type { ExecutionEnvironmentPlatform } from "@t3tools/contracts";
import { compareSemverVersions } from "@t3tools/shared/semver";

export const RUBATO_RELEASES_URL = "https://github.com/keepitmello/Rubato/releases";

/** What the release check needs to know about the computer; absent when it did not say. */
export type RubatoReleaseHost = Pick<ExecutionEnvironmentPlatform, "os" | "arch">;

/** What the release check reads from the screen: the server version, and what Rubato says of itself. */
export interface RubatoReleaseRead {
  /** The server version the screen shows and matches the result by. */
  readonly version: string;
  readonly host?: RubatoReleaseHost | undefined;
  /** The computer's Rubato release (/rubato/app version), when it is a packaged app that said so. */
  readonly current?: string | undefined;
}

/** The electron-updater feed file a packaged Rubato on this host reads; null where none is published. */
export function rubatoFeedFile(host: RubatoReleaseHost | undefined): string | null {
  if (host?.os === "darwin") return "latest-mac.yml";
  if (host?.os === "windows") return "latest.yml";
  return null;
}

/** The `version:` line of an electron-updater feed file. */
export function feedVersion(text: string): string | null {
  return /^version:\s*['"]?([^'"\s#]+)/m.exec(text)?.[1] ?? null;
}

async function get(url: string, accept: string, signal: AbortSignal) {
  const response = await fetch(url, { signal, headers: { Accept: accept } });
  if (!response.ok && response.status !== 404) {
    throw new Error(`Could not check releases (${response.status}). Try again.`);
  }
  return response;
}

/** The newer Rubato release for `currentVersion` on `host`, or null when it is current. */
export async function findRubatoUpdate(
  currentVersion: string,
  signal: AbortSignal,
  host?: RubatoReleaseHost,
): Promise<string | null> {
  const feed = rubatoFeedFile(host);
  let version: string | null;
  if (feed !== null) {
    const response = await get(`${RUBATO_RELEASES_URL}/latest/download/${feed}`, "text/plain", signal);
    if (response.status === 404) return null;
    version = feedVersion(await response.text());
  } else {
    // Public release pages avoid the anonymous API quota shared by devices on the same network.
    const response = await get(`${RUBATO_RELEASES_URL}/latest`, "application/json", signal);
    if (response.status === 404) return null;
    const tag = ((await response.json()) as { tag_name?: unknown }).tag_name;
    version = typeof tag === "string" ? (/^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(tag)?.[1] ?? null) : null;
  }
  if (version === null) throw new Error("Rubato's newest release does not name its version.");
  return compareSemverVersions(version, currentVersion) > 0 ? version : null;
}
