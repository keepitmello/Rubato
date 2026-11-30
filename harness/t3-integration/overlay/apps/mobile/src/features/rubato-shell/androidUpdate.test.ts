import type { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("expo", () => ({ requireOptionalNativeModule: () => null }));
vi.mock("../companions/rubatoHttp", () => ({
  awaitPrepared: vi.fn(), pairedEnvironmentIds: () => [], postRubato: vi.fn(), rubatoAuthorization: vi.fn(),
}));

const { findAndroidOffer, installAndroidOffer, isNewerBuild } = await import("./androidUpdate");

const build = (versionCode: number) => ({ versionCode, runtime: "b7fd3d01", sha256: "abc", size: 10, builtAt: null });
const mac = "env-mac" as EnvironmentId;
const pc = "env-pc" as EnvironmentId;

describe("a newer Android build from the paired desktop", () => {
  it("is newer only by a larger version code, and any build replaces a first install (version code 1)", () => {
    expect(isNewerBuild("29966000", build(29966001))).toBe(true);
    expect(isNewerBuild("29966000", build(29966000))).toBe(false);
    expect(isNewerBuild("29966000", build(29965999))).toBe(false);
    expect(isNewerBuild("1", build(29966000))).toBe(true);
    expect(isNewerBuild(null, build(29966000))).toBe(true);
    expect(isNewerBuild("1", null)).toBe(false);
    expect(isNewerBuild("1", { ...build(29966000), size: 0 })).toBe(false);
  });

  it("takes the newest build any desktop offers, and a desktop that does not answer is skipped", async () => {
    const asked: EnvironmentId[] = [];
    const ask = async (id: EnvironmentId) => {
      asked.push(id);
      if (id === pc) throw new Error("offline");
      return build(29966005);
    };
    expect(await findAndroidOffer("29966000", ask, [pc, mac])).toEqual({ environmentId: mac, build: build(29966005) });
    expect(asked).toEqual([pc, mac]);
    expect(await findAndroidOffer("29966009", ask, [mac])).toBeNull();
  });

  it("cannot install without the native installer (an iPhone, or a build before it)", async () => {
    expect(await installAndroidOffer({ environmentId: mac, build: build(29966005) })).toBe("unavailable");
  });
});
