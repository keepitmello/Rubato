// The desktop shows a thread's right-click menu natively, where the page translation
// (rubatoI18n.ts) cannot reach, so Rubato's own labels must already be Korean when the menu
// is built. Here uiText reads the real dictionary, as it does while the interface is Korean.
import korean from "@t3tools/shared/rubatoI18n.ko.json";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("../../rubatoI18n", async (original) => {
  const actual = await original<typeof import("../../rubatoI18n")>();
  const translator = actual.createUiTranslator(korean as unknown as import("../../rubatoI18n").UiDictionary);
  return {
    ...actual,
    uiText: (value: string) => translator.lookup(actual.normalizeUiText(value)) ?? value,
  };
});

const { buildThreadActionMenuItems } = await import("../threadActionMenu.logic");

describe("Rubato's labels in a thread's right-click menu, Korean interface", () => {
  it("names Fork thread in Korean", () => {
    const items = buildThreadActionMenuItems({
      canOperate: true,
      branch: null,
      isPinned: false,
      isSettled: false,
      autoSettleEnabled: true,
      isSnoozed: false,
      canSnoozeNow: true,
      isRegeneratingTitle: false,
      isRunning: false,
      hasCompletedRun: true,
      supports: { settlement: true, autoSettleOptOut: true, snooze: true, pinning: true, titleRegeneration: true, fork: true },
      snoozePresets: [],
    });
    expect(items.find((item) => item.id === "fork")?.label).toBe("스레드 fork");
  });
});
