// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { AndroidOffer } from "./androidUpdate";

let catalog = { isReady: false, environments: [] as { environmentId: string }[] };
const waitForRelease = () => Promise.withResolvers<void>();
let release = waitForRelease();
const download = vi.fn(async (offer: AndroidOffer) => ({ offer, fileUri: "file:///update.apk", cached: false }));
const build = (versionCode: number) => ({ versionCode, size: 100, runtime: null, sha256: null, builtAt: null });

vi.mock("expo-application", () => ({ nativeBuildVersion: "1" }));
vi.mock("gt-react-native", () => ({ useLocale: () => "en" }));
vi.mock("react-native", () => ({
  Platform: { OS: "android" }, Alert: { alert: vi.fn() },
  AppState: { addEventListener: () => ({ remove() {} }) },
}));
vi.mock("../../state/environments", () => ({ useEnvironments: () => catalog }));
vi.mock("expo", () => ({ requireOptionalNativeModule: () => null }));
vi.mock("../companions/rubatoHttp", () => ({}));
vi.mock("./androidUpdate", async (importOriginal) => {
  const real = await importOriginal<typeof import("./androidUpdate")>();
  return {
    ...real,
    hasAndroidInstaller: () => true,
    canInstallAndroidUpdate: () => true,
    findAndroidOffer: (installed: string, options: Parameters<typeof real.findAndroidOffer>[1]) =>
      real.findAndroidOffer(installed, {
        ...options,
        fetchRelease: async () => {
          await release.promise;
          return { source: "github", downloadUrl: "https://example.org/update.apk", build: build(2) };
        },
        askDesktop: async () => build(3),
      }),
    downloadAndroidOffer: download,
  };
});

it.each([[true, false], [true, true], [false, false]])("checks the restored catalog (paired: %s, release ready early: %s)", async (paired, earlyRelease) => {
  vi.resetModules();
  const { RubatoAndroidUpdateHost } = await import("./RubatoAndroidUpdateHost");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  catalog = { isReady: false, environments: [] };
  release = waitForRelease();
  download.mockClear();
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(RubatoAndroidUpdateHost)));
    if (earlyRelease) await act(async () => release.resolve());
    catalog = { isReady: true, environments: paired ? [{ environmentId: "pc" }] : [] };
    await act(async () => root.render(createElement(RubatoAndroidUpdateHost)));
    await act(async () => release.resolve());
    expect(download.mock.calls.map(([offer]) => offer.build.versionCode)).toEqual([paired ? 3 : 2]);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
