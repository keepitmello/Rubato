import { expect, it, vi } from "vite-plus/test";

const { values } = vi.hoisted(() => ({ values: new Map<string, string>() }));
vi.mock("expo-sqlite/kv-store", () => ({
  default: {
    getItemSync: (key: string) => values.get(key) ?? null,
    setItemSync: (key: string, value: string) => values.set(key, value),
  },
}));

it("keeps separate choices for the built-in mascots and can return to the original picture", async () => {
  const { companionMascotEnabled, hasCompanionMascot, setCompanionMascot } = await import("./companionAvatarDisplay");
  expect(hasCompanionMascot("other")).toBe(false);
  expect(companionMascotEnabled("segno")).toBe(false);
  expect(companionMascotEnabled("roo")).toBe(false);
  setCompanionMascot("segno", true);
  expect(companionMascotEnabled("segno")).toBe(true);
  expect(companionMascotEnabled("roo")).toBe(false);
  setCompanionMascot("other", true);
  expect(values.size).toBe(1);

  vi.resetModules();
  const reopened = await import("./companionAvatarDisplay");
  expect(reopened.companionMascotEnabled("segno")).toBe(true);
  reopened.setCompanionMascot("roo", true);
  reopened.setCompanionMascot("segno", false);
  expect(reopened.companionMascotEnabled("segno")).toBe(false);
  expect(reopened.companionMascotEnabled("roo")).toBe(true);
});
