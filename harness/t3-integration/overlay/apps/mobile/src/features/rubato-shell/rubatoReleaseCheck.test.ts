import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { feedVersion, findRubatoUpdate, RUBATO_RELEASES_URL, rubatoFeedFile } from "./rubatoReleaseCheck";

const signal = new AbortController().signal;

function stubFetch(routes: Record<string, { status?: number; body: string }>) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    calls.push(url);
    const route = routes[url];
    if (!route) return new Response("Not Found", { status: 404 });
    return new Response(route.body, { status: route.status ?? 200 });
  });
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe("rubatoFeedFile", () => {
  it("reads the feed the desktop updater reads on each platform", () => {
    expect(rubatoFeedFile({ os: "darwin", arch: "arm64" })).toBe("latest-mac.yml");
    expect(rubatoFeedFile({ os: "windows", arch: "x64" })).toBe("latest.yml");
    expect(rubatoFeedFile({ os: "linux", arch: "x64" })).toBeNull();
    expect(rubatoFeedFile(undefined)).toBeNull();
  });
});

describe("feedVersion", () => {
  it("reads the version line of a feed file", () => {
    expect(feedVersion("version: 0.1.27\nfiles:\n  - url: Rubato-0.1.27-arm64.zip\n")).toBe("0.1.27");
    expect(feedVersion("version: '0.1.28'\n")).toBe("0.1.28");
    expect(feedVersion("files: []\n")).toBeNull();
  });
});

describe("findRubatoUpdate", () => {
  it("offers the version the Mac's feed names when it is newer than the Mac's Rubato", async () => {
    const calls = stubFetch({
      [`${RUBATO_RELEASES_URL}/latest/download/latest-mac.yml`]: { body: "version: 0.1.28\n" },
    });
    expect(await findRubatoUpdate("0.1.27", signal, { os: "darwin", arch: "arm64" })).toBe("0.1.28");
    expect(calls).toEqual([`${RUBATO_RELEASES_URL}/latest/download/latest-mac.yml`]);
  });

  it("reads the Windows feed for a Windows computer", async () => {
    stubFetch({ [`${RUBATO_RELEASES_URL}/latest/download/latest.yml`]: { body: "version: 0.1.28\n" } });
    expect(await findRubatoUpdate("0.1.28", signal, { os: "windows", arch: "x64" })).toBeNull();
    expect(await findRubatoUpdate("0.1.20", signal, { os: "windows", arch: "x64" })).toBe("0.1.28");
  });

  it("offers nothing while the newest release has no feed for that platform yet", async () => {
    stubFetch({ [`${RUBATO_RELEASES_URL}/latest/download/latest.yml`]: { body: "version: 0.1.28\n" } });
    expect(await findRubatoUpdate("0.1.27", signal, { os: "darwin", arch: "arm64" })).toBeNull();
  });

  it("falls back to the newest release tag when the computer's platform is unknown", async () => {
    stubFetch({ [`${RUBATO_RELEASES_URL}/latest`]: { body: JSON.stringify({ tag_name: "v0.1.28" }) } });
    expect(await findRubatoUpdate("0.1.27", signal)).toBe("0.1.28");
    expect(await findRubatoUpdate("0.1.28", signal)).toBeNull();
  });

  it("says so in words when GitHub refuses", async () => {
    stubFetch({ [`${RUBATO_RELEASES_URL}/latest/download/latest-mac.yml`]: { status: 503, body: "" } });
    await expect(findRubatoUpdate("0.1.27", signal, { os: "darwin", arch: "arm64" })).rejects.toThrow(
      "Could not check releases (503). Try again.",
    );
  });
});
