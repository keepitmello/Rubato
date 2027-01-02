import { describe, expect, it } from "vite-plus/test";
import { appVector } from "@t3tools/shared/rubatoCompanionApps";
import { mobileColumn, MOBILE_COLUMNS, PANE_BREAKPOINTS, type MobileColumnKind } from "../../lib/rubatoResponsive";
import { cardFieldFitsHalf, computeMobileTableLayout, parseTableCell } from "../../lib/rubatoMarkdownSegments";
import {
  BUBBLE_PADDING_X, HEADER_AVATAR, HEADER_BUTTON, HEADER_DEPTH, HEADER_NAME_HEIGHT,
  ROOM_RIGHT, ROOM_SIDE, roomArtwork, roomLayout, roomPortalContent, timeRevealOffset, timeRevealWidth,
} from "./roomLayout";

describe("room geometry", () => {
  it("keeps the iPhone's original text bubble and header", () => {
    const layout = roomLayout(390, 1, 47, false);
    expect(layout.bubbleWidth).toBe(270);
    expect([HEADER_AVATAR, HEADER_NAME_HEIGHT, HEADER_DEPTH]).toEqual([59, 31, 86]);
    expect(layout.compactHeader).toBe(false);
    expect(layout.nameHeight).toBe(HEADER_NAME_HEIGHT);
    expect(layout.avatarTop).toBe(47);
    expect(layout.headerBottom).toBe(layout.portalTop + HEADER_BUTTON);
  });

  it.each([false, true])("separates all three actions, face, name, portal and rail (Android: %s)", android => {
    for (const width of [312, 320, 360, 366, 367, 375, 390, 402, 680]) {
      for (const scale of [1, 1.2, 1.5, 2]) {
        const layout = roomLayout(width, scale, 36, android);
        const actionsBottom = layout.actionsTop + HEADER_BUTTON;
        const portalLeft = width - ROOM_SIDE - layout.portalWidth;
        const portalBottom = layout.portalTop + layout.portalHeight;
        expect(layout.portalTop).toBeGreaterThan(actionsBottom);
        expect(layout.portalHeight).toBeGreaterThanOrEqual(HEADER_BUTTON);
        expect(layout.portalWidth).toBeGreaterThanOrEqual(HEADER_BUTTON);
        expect(portalLeft).toBeGreaterThan((width + HEADER_AVATAR) / 2);
        expect(layout.headerBottom).toBeGreaterThanOrEqual(portalBottom);
        if (layout.compactHeader) {
          expect(layout.avatarTop).toBeGreaterThan(actionsBottom);
          expect(layout.avatarTop + HEADER_AVATAR - 11).toBeGreaterThanOrEqual(portalBottom);
        } else {
          expect(width - ROOM_SIDE - 3 * HEADER_BUTTON).toBeGreaterThan((width + HEADER_AVATAR) / 2);
          expect(portalLeft).toBeGreaterThan((width + layout.nameWidth + 39) / 2);
        }
      }
    }
  });

  it.each([
    [320, 20, 1.5], [375, 24, 1.5], [360, 32, 1], [360 - 48, 40, 1.3], [390, 47, 1], [448, 36, 1.15], [480, 48, 1.5],
  ] as const)("fits the safe frame %d, inset %d, scale %f", (width, top, scale) => {
    const layout = roomLayout(width, scale, top, true);
    expect(layout.headerTop).toBeGreaterThanOrEqual(top);
    expect(layout.headerBottom).toBeGreaterThanOrEqual(layout.headerTop + Math.max(HEADER_BUTTON,layout.nameHeight));
    expect(layout.nameHeight).toBeGreaterThanOrEqual(21 * scale + 10);
    expect(layout.nameWidth + 39).toBeLessThanOrEqual(width - 2 * ROOM_SIDE);
    expect(layout.blockWidth).toBeGreaterThanOrEqual(layout.bubbleWidth);
    expect(layout.blockWidth).toBeLessThan(width - 2 * ROOM_SIDE);
    const measured = 61.3 * scale;
    const reveal = timeRevealWidth(scale, measured);
    const boxWidth = reveal - ROOM_SIDE;
    expect(boxWidth).toBeGreaterThan(measured);
    expect(width - ROOM_RIGHT + timeRevealOffset(reveal) - boxWidth).toBe(width);
    expect(width - ROOM_RIGHT + timeRevealOffset(reveal) - reveal).toBe(width - ROOM_SIDE);
    for (const outer of [layout.blockWidth, layout.bubbleWidth]) {
      const inner = outer - BUBBLE_PADDING_X * 2 - 1;
      const cols = ["이름", "소요 시간", "비용", "상태", "메모"].map(parseTableCell);
      const fit = computeMobileTableLayout(cols.slice(0, 2), [], inner, 13 * scale);
      expect(fit.mode === "fit" && fit.columnWidths.reduce((sum, w) => sum + w, 0)).toBe(inner);
      const wide = computeMobileTableLayout(cols, [], inner, 13 * scale);
      expect(wide.mode === "sticky" && wide.firstColumnWidth).toBeLessThan(inner / 2);
      if (wide.mode === "sticky") {
        let edge = wide.firstColumnWidth;
        expect(wide.otherColumnWidths.some(w => (edge += w) === inner)).toBe(true);
      }
    }
  });

  it("switches to scrolling and full-width card fields at larger type", () => {
    const cols = ["소요 시간", "추정 비용", "남은 시간"].map(parseTableCell);
    expect(computeMobileTableLayout(cols, [], 250, 13).mode).toBe("fit");
    expect(computeMobileTableLayout(cols, [], 250, 17).mode).toBe("sticky");
    expect(cardFieldFitsHalf("상태", "완료", 250, 13)).toBe(true);
    expect(cardFieldFitsHalf("상태", "완료", 250, 17)).toBe(false);
    expect(cardFieldFitsHalf("상태", "결제 일정 확인 중입니다", 250, 13)).toBe(false);
  });
});

describe("chat room portal", () => {
  it("renders chat wallpapers only from native colors, gradients, or usable image URLs", () => {
    expect(roomArtwork("sky.png")).toEqual(roomArtwork());
    expect(roomArtwork("sky.png", "/signed/sky").backgroundUrl).toBe("/signed/sky");
    expect(roomArtwork("https://example.com/clouds.jpg").backgroundUrl).toBe("https://example.com/clouds.jpg");
    expect(roomArtwork("navy").backgroundColor).toBe("navy");
    const gradient = "linear-gradient(125deg, navy, teal)";
    expect(roomArtwork(gradient).backgroundImage).toBe(gradient);
  });
  it("uses the house and localized title unless a companion provides its own", () => {
    expect(roomPortalContent(undefined, "세뇨의 방")).toMatchObject({ title: "세뇨의 방", iconPath: null });
    expect(roomPortalContent({ title: "  ", icon: "not-a-vector" }, "Segno’s Room"))
      .toMatchObject({ title: "Segno’s Room", iconPath: null, iconUrl: undefined });
    expect(roomPortalContent({ title: " 작업실 ", icon: "star", background: "teal" }, "세뇨의 방"))
      .toMatchObject({ title: "작업실", iconPath: appVector("star").path, backgroundColor: "teal" });
  });

  it("uses signed image paths, web images and native gradients without exposing local file paths", () => {
    const assets = { icon: "icons/door.png", background: "paper.jpg" };
    const signed = { iconUrl: "/_asset?icon", backgroundUrl: "/_asset?paper" };
    expect(roomPortalContent(assets, "Room")).toMatchObject({ iconUrl: undefined, backgroundUrl: undefined });
    expect(roomPortalContent({ ...assets, ...signed }, "Room")).toMatchObject(signed);
    const icon = "https://example.com/door.png";
    const background = "linear-gradient(120deg, teal, purple)";
    expect(roomPortalContent({ icon, background }, "Room")).toMatchObject({ iconUrl: icon, backgroundImage: background });
    expect(roomPortalContent({ background: icon }, "Room").backgroundUrl).toBe(icon);
  });
});

describe("safe reading columns", () => {
  it.each([360, 500, 599, 600, 680, 720, 768, 820, 834, 1024, 1366])("centres in a %dpt pane", pane => {
    const insets = { left: 30, right: 8 };
    for (const kind of Object.keys(MOBILE_COLUMNS) as MobileColumnKind[]) {
      const col = mobileColumn(kind, pane, insets);
      expect(col.left + col.width + col.right).toBe(pane);
      expect(col.left - insets.left).toBe(col.right - insets.right);
      expect(col.contentWidth + 2 * col.inset).toBe(col.width);
      expect(col.width).toBeLessThanOrEqual(MOBILE_COLUMNS[kind].maxWidth);
    }
    const room = mobileColumn("conversation", pane, insets);
    const controls = mobileColumn("control", pane, insets);
    expect(controls.width).toBe(room.width);
    expect(room.widthClass).toBe(room.safeWidth < PANE_BREAKPOINTS.medium ? "compact"
      : room.safeWidth < PANE_BREAKPOINTS.expanded ? "medium" : "expanded");
    const layout = roomLayout(room.width, 1.3, 28, true);
    expect(layout.blockWidth).toBeLessThan(room.contentWidth);
    expect(layout.bubbleWidth).toBeLessThanOrEqual(layout.blockWidth);
    if (pane >= 768) {
      expect(room.gutter).toBeGreaterThan(0);
      expect(layout.blockWidth).toBeLessThanOrEqual(600);
      expect(layout.bubbleWidth).toBeLessThanOrEqual(520);
    }
  });
});
