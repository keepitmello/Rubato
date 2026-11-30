import { expect, it, vi } from "vite-plus/test";

const { values } = vi.hoisted(() => ({ values: new Map<string, string>() }));
vi.mock("expo-sqlite/kv-store", () => ({
  default: {
    getItemSync: (key: string) => values.get(key) ?? null,
    setItemSync: (key: string, value: string) => values.set(key, value),
  },
}));

it("keeps the built-in companion's mascot choice and can return to the original picture", async () => {
  const { companionMascotEnabled, hasCompanionMascot, setCompanionMascot } = await import("./companionAvatarDisplay");
  // Only Segno ships a mascot; a companion someone made has its own picture.
  expect(hasCompanionMascot("other")).toBe(false);
  expect(hasCompanionMascot("roo")).toBe(false);
  expect(companionMascotEnabled("segno")).toBe(false);
  setCompanionMascot("segno", true);
  expect(companionMascotEnabled("segno")).toBe(true);
  setCompanionMascot("other", true);
  expect(companionMascotEnabled("other")).toBe(false);
  expect(values.size).toBe(1);

  vi.resetModules();
  const reopened = await import("./companionAvatarDisplay");
  expect(reopened.companionMascotEnabled("segno")).toBe(true);
  reopened.setCompanionMascot("segno", false);
  expect(reopened.companionMascotEnabled("segno")).toBe(false);
});
