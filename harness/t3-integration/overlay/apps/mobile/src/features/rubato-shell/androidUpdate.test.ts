import type { EnvironmentId } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("expo", () => ({ requireOptionalNativeModule: () => null }));
vi.mock("../companions/rubatoHttp", () => ({
  awaitPrepared: vi.fn(), pairedEnvironmentIds: () => [], postRubato: vi.fn(), rubatoAuthorization: vi.fn(),
}));

interface MockFileEntry {
  name: string;
  size: number;
  sha256: string;
}

const mockCache = new Map<string, MockFileEntry>();
let nextDownloadResult: { size: number; sha256: string } = { size: 10, sha256: "a".repeat(64) };
const downloadCalls: Array<{ url: string; destName: string; headers?: Record<string, string> }> = [];

class MockFile {
  readonly name: string;
  uri: string;
  constructor(_base: unknown, name: string) {
    this.name = name;
    this.uri = `file:///cache/${name}`;
  }
  get exists() {
    return mockCache.has(this.name);
  }
  get size() {
    return mockCache.get(this.name)?.size ?? 0;
  }
  async digest(_algorithm: string) {
    return mockCache.get(this.name)?.sha256 ?? "";
  }
  delete() {
    mockCache.delete(this.name);
  }
  async move(target: MockFile) {
    const entry = mockCache.get(this.name);
    if (!entry) throw new Error("missing source");
    mockCache.delete(this.name);
    mockCache.set(target.name, { ...entry, name: target.name });
    this.uri = target.uri;
  }
  static async downloadFileAsync(
    url: string,
    destination: MockFile,
    options?: { headers?: Record<string, string> },
  ) {
    downloadCalls.push({ url, destName: destination.name, headers: options?.headers });
    mockCache.set(destination.name, {
      name: destination.name,
      size: nextDownloadResult.size,
      sha256: nextDownloadResult.sha256,
    });
    return destination;
  }
}

vi.mock("expo-file-system", () => ({
  File: MockFile,
  Paths: {
    cache: {
      list: () => [...mockCache.keys()].map((name) => new MockFile(null, name)),
    },
  },
}));

const {
  downloadAndroidOffer,
  fetchGithubAndroidOffer,
  findAndroidOffer,
  installAndroidOffer,
  isNewerBuild,
  parseAndroidBuild,
  RUBATO_ANDROID_RELEASE_APK_URL,
  RUBATO_ANDROID_RELEASE_MANIFEST_URL,
} = await import("./androidUpdate");

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const build = (versionCode: number, sha256: string | null = SHA_A, size = 10) => ({
  versionCode,
  runtime: "b7fd3d01",
  sha256,
  size,
  builtAt: null,
});
const mac = "env-mac" as EnvironmentId;
const pc = "env-pc" as EnvironmentId;

afterEach(() => {
  mockCache.clear();
  downloadCalls.length = 0;
  nextDownloadResult = { size: 10, sha256: SHA_A };
  vi.unstubAllGlobals();
});

describe("Android APK update discovery", () => {
  it("validates Rubato.json payloads and requires SHA-256 for release manifests", () => {
    expect(parseAndroidBuild(build(29966001), { requireSha256: true })).toEqual(build(29966001));
    expect(parseAndroidBuild(build(29966001, null), { requireSha256: true })).toBeNull();
    expect(parseAndroidBuild(build(29966001, "not-a-sha"), { requireSha256: true })).toBeNull();
    expect(parseAndroidBuild(build(0), { requireSha256: true })).toBeNull();
    expect(parseAndroidBuild(build(29966001, SHA_A, 0), { requireSha256: true })).toBeNull();
  });

  it("is newer only by a larger version code, and any build replaces a first install (version code 1)", () => {
    expect(isNewerBuild("29966000", build(29966001))).toBe(true);
    expect(isNewerBuild("29966000", build(29966000))).toBe(false);
    expect(isNewerBuild("29966000", build(29965999))).toBe(false);
    expect(isNewerBuild("1", build(29966000))).toBe(true);
    expect(isNewerBuild(null, build(29966000))).toBe(true);
    expect(isNewerBuild("1", null)).toBe(false);
    expect(isNewerBuild("1", build(29966000, SHA_A, 0))).toBe(false);
  });

  it("reads the latest GitHub Release Rubato.json and pins the tag APK URL when redirected", async () => {
    const manifest = build(29966010);
    const fakeFetch = vi.fn(async (url: string | URL | Request) => {
      expect(String(url)).toBe(RUBATO_ANDROID_RELEASE_MANIFEST_URL);
      const response = new Response(JSON.stringify(manifest), { status: 200 });
      Object.defineProperty(response, "url", {
        value: "https://github.com/keepitmello/Rubato/releases/download/v0.1.67/Rubato.json",
      });
      return response;
    });
    expect(await fetchGithubAndroidOffer(fakeFetch as unknown as typeof fetch)).toEqual({
      source: "github",
      downloadUrl: "https://github.com/keepitmello/Rubato/releases/download/v0.1.67/Rubato.apk",
      build: manifest,
    });
  });

  it("falls back to the latest/download/Rubato.apk URL when GitHub redirects to a CDN asset URL", async () => {
    const manifest = build(29966010);
    const fakeFetch = vi.fn(async () => {
      const response = new Response(JSON.stringify(manifest), { status: 200 });
      Object.defineProperty(response, "url", {
        value: "https://release-assets.githubusercontent.com/github-production-release-asset/12345",
      });
      return response;
    });
    expect(await fetchGithubAndroidOffer(fakeFetch as unknown as typeof fetch)).toEqual({
      source: "github",
      downloadUrl: RUBATO_ANDROID_RELEASE_APK_URL,
      build: manifest,
    });
  });

  it("finds GitHub Release updates even when no desktop is paired", async () => {
    const release = { source: "github" as const, downloadUrl: RUBATO_ANDROID_RELEASE_APK_URL, build: build(29966010) };
    expect(
      await findAndroidOffer("29966000", {
        fetchRelease: async () => release,
        environments: [],
      }),
    ).toEqual(release);
  });

  it("prefers GitHub on equal versionCode, and prefers a newer local desktop build when higher", async () => {
    const release = { source: "github" as const, downloadUrl: RUBATO_ANDROID_RELEASE_APK_URL, build: build(29966005) };
    expect(
      await findAndroidOffer("29966000", {
        fetchRelease: async () => release,
        askDesktop: async () => build(29966005),
        environments: [mac],
      }),
    ).toEqual(release);

    expect(
      await findAndroidOffer("29966000", {
        fetchRelease: async () => release,
        askDesktop: async () => build(29966009),
        environments: [mac],
      }),
    ).toEqual({ source: "desktop", environmentId: mac, build: build(29966009) });
  });

  it("takes the newest build any desktop offers when GitHub is unavailable, skipping offline desktops", async () => {
    const asked: EnvironmentId[] = [];
    const ask = async (id: EnvironmentId) => {
      asked.push(id);
      if (id === pc) throw new Error("offline");
      return build(29966005);
    };
    const failRelease = async () => { throw new Error("network down"); };
    expect(await findAndroidOffer("29966000", { fetchRelease: failRelease, askDesktop: ask, environments: [pc, mac] }))
      .toEqual({ source: "desktop", environmentId: mac, build: build(29966005) });
    expect(asked).toEqual([pc, mac]);
    expect(await findAndroidOffer("29966009", { fetchRelease: failRelease, askDesktop: ask, environments: [mac] }))
      .toBeNull();
  });
});

describe("Android APK download, cache reuse, and integrity verification", () => {
  it("downloads from GitHub, verifies size and SHA-256, removes stale APKs, and reuses the cached file", async () => {
    mockCache.set("rubato-update-29966000.apk", { name: "rubato-update-29966000.apk", size: 10, sha256: SHA_B });
    const offer = {
      source: "github" as const,
      downloadUrl: RUBATO_ANDROID_RELEASE_APK_URL,
      build: build(29966010, SHA_A, 10),
    };

    const first = await downloadAndroidOffer(offer);
    expect(first).toEqual({ offer, fileUri: "file:///cache/rubato-update-29966010.apk", cached: false });
    expect(downloadCalls).toHaveLength(1);
    expect(downloadCalls[0]).toEqual({
      url: RUBATO_ANDROID_RELEASE_APK_URL,
      destName: "rubato-update-29966010.apk.part",
      headers: undefined,
    });
    expect(mockCache.has("rubato-update-29966000.apk")).toBe(false);
    expect(mockCache.has("rubato-update-29966010.apk")).toBe(true);

    const second = await downloadAndroidOffer(offer);
    expect(second).toEqual({ offer, fileUri: "file:///cache/rubato-update-29966010.apk", cached: true });
    expect(downloadCalls).toHaveLength(1);
  });

  it("keeps the APK until Android reports that build installed, then frees only that download", async () => {
    const offer = { source: "github" as const, downloadUrl: RUBATO_ANDROID_RELEASE_APK_URL, build: build(29966010) };
    const options = { environments: [], fetchRelease: async () => offer };
    const { fileUri } = await downloadAndroidOffer(offer);
    const installedApk = fileUri.split("/").pop()!;
    expect(await findAndroidOffer("29966000", options)).toEqual(offer);
    expect(mockCache.has(installedApk)).toBe(true); // Cancelled installer: retry without downloading.

    const newer = "rubato-update-29966011.apk";
    mockCache.set(newer, { name: newer, size: 10, sha256: SHA_B });
    mockCache.set("unrelated.tmp", { name: "unrelated.tmp", size: 7, sha256: SHA_B });
    expect(await findAndroidOffer("29966010", { ...options, fetchRelease: async () => null })).toBeNull();
    expect([...mockCache.keys()].sort()).toEqual([newer, "unrelated.tmp"]);
    expect(downloadCalls).toHaveLength(1);
  });

  it("fails closed and cleans up the partial file when size or SHA-256 does not match", async () => {
    const offer = {
      source: "github" as const,
      downloadUrl: RUBATO_ANDROID_RELEASE_APK_URL,
      build: build(29966011, SHA_A, 10),
    };

    nextDownloadResult = { size: 7, sha256: SHA_A };
    await expect(downloadAndroidOffer(offer)).rejects.toThrow("The download was incomplete.");
    expect(mockCache.size).toBe(0);

    nextDownloadResult = { size: 10, sha256: SHA_B };
    await expect(downloadAndroidOffer(offer)).rejects.toThrow("The downloaded update failed integrity verification.");
    expect(mockCache.size).toBe(0);
  });

  it("cannot install without the native installer (an iPhone, or a build before it)", async () => {
    expect(await installAndroidOffer({ source: "desktop", environmentId: mac, build: build(29966005) })).toBe("unavailable");
  });
});
