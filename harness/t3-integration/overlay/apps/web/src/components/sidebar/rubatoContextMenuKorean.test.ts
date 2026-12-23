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

const { buildThreadActionMenuItems, buildSidebarThreadMenuItems, buildDraftActionMenuItems } = await import("../threadActionMenu.logic");

describe("Rubato's labels in a thread's right-click menu, Korean interface", () => {
  it("localizes the fork action label in Korean", () => {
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
    const forkLabel = items.find((item) => item.id === "fork")?.label;
    expect(forkLabel).toBeTruthy();
    expect(forkLabel).toMatch(/[가-힣]/);
  });
});

const base = {
  canOperate: true,
  branch: "main",
  isPinned: false,
  isSettled: false,
  isRunning: false,
  canContinueElsewhere: true,
  canMoveWorkspace: true,
  supports: { settlement: true, pinning: true, fork: true },
};

describe("desktop thread context menu", () => {
  it("keeps six actions and a single workspace submenu, including while a turn runs", () => {
    const menu = buildSidebarThreadMenuItems({ ...base, isRunning: true });
    expect(menu.map((item) => item.id)).toEqual([
      "settle", "watch-later", "pin", "rename", "fork", "more", "archive",
    ]);
    expect(menu.every((item) => /[가-힣]/.test(item.label))).toBe(true);
    expect(menu.filter((item) => item.children).map((item) => item.id)).toEqual(["more"]);
    const tools = menu.find((item) => item.id === "more")!.children!;
    expect(tools.map((item) => item.id)).toEqual([
      "copy-path", "copy-branch", "copy-thread", "copy-thread-id", "move-workspace",
      "continue-elsewhere", "project-settings",
    ]);
    expect(tools.filter((item) => item.disabled).map((item) => item.id)).toEqual([
      "move-workspace", "continue-elsewhere",
    ]);
    expect(menu.filter((item) => item.disabled).map((item) => item.id)).toEqual(["archive"]);
  });

  it("offers removal, unpin and reopen, but never enables a write on a read-only host", () => {
    const menu = buildSidebarThreadMenuItems({
      ...base, watchLater: true, isPinned: true, isSettled: true, canOperate: false,
    });
    expect(menu.filter((item) => item.disabled).map((item) => item.id)).toEqual([
      "unsettle", "remove-watch-later", "unpin", "rename", "fork", "archive",
    ]);
    expect(menu[1]?.id).toBe("remove-watch-later");
    expect(menu[1]?.label).toMatch(/[가-힣]/);
    expect(menu[1]?.children).toBeUndefined();
  });

  it("keeps drafts local and limits search and unsupported hosts to valid tools", () => {
    const draft = buildDraftActionMenuItems({ hasPath: true, hasBranch: false, hasProject: true });
    expect(draft.map((item) => item.id)).toEqual(["copy", "project-settings"]);
    const menu = buildSidebarThreadMenuItems({
      ...base, branch: null, canRename: false, supports: { ...base.supports, fork: false },
    });
    expect(menu.find((item) => item.id === "rename")?.disabled).toBe(true);
    expect(menu.some((item) => item.id === "fork")).toBe(false);
    expect(menu.flatMap((item) => item.children ?? []).some((item) => item.id === "copy-branch")).toBe(false);
  });
});

const { withThreadMenuIcons } = await import("../../contextMenuFallback");

it("uses the same outline, minus and ellipsis on the web and native menus", () => {
  const items = [false, true].flatMap((watchLater) =>
    buildSidebarThreadMenuItems({ ...base, watchLater }).filter((item) =>
      ["watch-later", "remove-watch-later", "more"].includes(item.id)),
  );
  expect(items.map((item) => item.icon)).toEqual(["bookmark", "ellipsis", "bookmark-minus", "ellipsis"]);
  const operations: string[] = [];
  class FakePath {
    constructor(readonly d?: string) {}
    arc() {}
    roundRect() {}
    moveTo() {}
    lineTo() {}
  }
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      scale() {},
      clearRect() { operations.length = 0; },
      stroke(path: FakePath) { operations.push(path.d ?? "circle"); },
    }),
    toDataURL: () => operations.join("|"),
  };
  try {
    vi.stubGlobal("window", {});
    expect(withThreadMenuIcons(items)).toBe(items);
    vi.stubGlobal("window", { desktopBridge: {} });
    vi.stubGlobal("Path2D", FakePath);
    vi.stubGlobal("document", { createElement: () => canvas });
    vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "currentColor" }));
    const native = withThreadMenuIcons(items);
    expect([canvas.width, canvas.height]).toEqual([32, 32]);
    expect(native[0]?.iconImage).toBeTruthy();
    expect(native[1]?.iconImage).toBe("circle|circle|circle");
    expect(native[2]?.iconImage?.split("|")).toEqual([native[0]?.iconImage, "M9 9h6"]);
    expect(native[1]?.children?.find((item) => item.id === "copy-path")?.iconImage).toBeTruthy();
  } finally {
    vi.unstubAllGlobals();
  }
});
