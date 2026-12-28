import { describe, expect, it } from "vite-plus/test";

import {
  ROOM_ART_MAX_PX,
  ROOM_ART_MIN_PX,
  ROOM_ART_SHARE,
  ROOM_ART_TOP_CLEARANCE_PX,
  ROOM_CHAT_MIN_PX,
  ROOM_PANEL_DOCK_MIN_PX,
  ROOM_PANEL_MAX_PX,
  ROOM_PANEL_MIN_PX,
  ROOM_RAIL_COMPACT_PX,
  ROOM_RAIL_WIDE_PX,
  ROOM_TOPBAR_PX,
  resolveCompanionRoomLayout,
} from "./rubatoCompanionRoomLayout";

const SEGNO_ASPECT = 804 / 1100;

describe("resolveCompanionRoomLayout", () => {
  it("keeps Segno visible across laptop/desktop zoom levels up to 175% while docking or collapsing the records panel", () => {
    // Laptop 1440x900 minus 52px app rail at 100%, 125%, 150%, 175% zoom.
    for (const [zoom, expectedPanel] of [
      [1.0, "docked"],
      [1.25, "closed"],
      [1.5, "closed"],
      [1.75, "closed"],
    ] as const) {
      const layout = resolveCompanionRoomLayout({
        rootWidth: 1440 / zoom - 52,
        rootHeight: 900 / zoom,
        artAspect: SEGNO_ASPECT,
        panelPreferredOpen: true,
        panelOverlayOpen: false,
      });
      expect(layout.panelMode).toBe(expectedPanel);
      expect(layout.showArt).toBe(true);
      expect(layout.chatWidth).toBeGreaterThanOrEqual(ROOM_CHAT_MIN_PX);
      expect(layout.artHeight).toBeGreaterThanOrEqual(ROOM_ART_MIN_PX);
      // Art never clips off the right edge of the space.
      expect(layout.artLeft + layout.artWidth).toBeLessThanOrEqual(layout.spaceWidth);
      // Chat never overlaps the left timeline rail.
      expect(layout.chatLeft).toBeGreaterThanOrEqual(layout.railWidth);
      // Art sits cleanly beside the chat column.
      expect(layout.artLeft).toBe(layout.chatLeft + layout.chatWidth + layout.gap);
    }
  });

  it("switches the records panel to an overlay when explicitly opened on narrow/zoomed viewports", () => {
    const narrow = resolveCompanionRoomLayout({
      rootWidth: ROOM_PANEL_DOCK_MIN_PX - 1,
      rootHeight: 720,
      artAspect: SEGNO_ASPECT,
      panelPreferredOpen: true,
      panelOverlayOpen: true,
    });
    expect(narrow.panelMode).toBe("overlay");
    expect(narrow.panelWidth).toBe(0);
    expect(narrow.showArt).toBe(true);

    const wide = resolveCompanionRoomLayout({
      rootWidth: ROOM_PANEL_DOCK_MIN_PX,
      rootHeight: 900,
      artAspect: SEGNO_ASPECT,
      panelPreferredOpen: true,
      panelOverlayOpen: false,
    });
    expect(wide.panelMode).toBe("docked");
    expect(wide.panelWidth).toBeGreaterThanOrEqual(ROOM_PANEL_MIN_PX);
    expect(wide.panelWidth).toBeLessThanOrEqual(ROOM_PANEL_MAX_PX);
  });

  it("centers the chat column cleanly when the illustration is hidden or absent", () => {
    const layout = resolveCompanionRoomLayout({
      rootWidth: 1600,
      rootHeight: 900,
      artAspect: 0,
      panelPreferredOpen: false,
      panelOverlayOpen: false,
    });
    expect(layout.showArt).toBe(false);
    expect(layout.artWidth).toBe(0);
    const leftSpace = layout.chatLeft - layout.railWidth;
    const rightSpace = layout.spaceWidth - 16 - (layout.chatLeft + layout.chatWidth);
    expect(Math.abs(leftSpace - rightSpace)).toBeLessThanOrEqual(1);
  });

  it("scales Segno monotonically with width and steps aside only when too narrow for minimum chat + art", () => {
    const widths = [1200, 1000, 860, 740, 680];
    const artWidths = widths.map(
      (w) =>
        resolveCompanionRoomLayout({
          rootWidth: w,
          rootHeight: 720,
          artAspect: SEGNO_ASPECT,
          panelPreferredOpen: false,
          panelOverlayOpen: false,
        }).artWidth,
    );
    for (let i = 1; i < artWidths.length; i++) {
      expect(artWidths[i]!).toBeLessThanOrEqual(artWidths[i - 1]!);
      expect(artWidths[i]!).toBeGreaterThan(0);
    }

    const veryNarrow = resolveCompanionRoomLayout({
      rootWidth: 520,
      rootHeight: 600,
      artAspect: SEGNO_ASPECT,
      panelPreferredOpen: true,
      panelOverlayOpen: false,
    });
    expect(veryNarrow.showArt).toBe(false);
    expect(veryNarrow.railWidth).toBe(ROOM_RAIL_COMPACT_PX);
    expect(veryNarrow.chatLeft + veryNarrow.chatWidth).toBeLessThanOrEqual(veryNarrow.spaceWidth);
  });

  it("keeps inline task card height strictly above the character art so it never covers Segno", () => {
    const tall = resolveCompanionRoomLayout({
      rootWidth: 1600,
      rootHeight: 1000,
      artAspect: SEGNO_ASPECT,
      panelPreferredOpen: false,
      panelOverlayOpen: false,
    });
    expect(tall.showInlineTasks).toBe(true);
    expect(tall.inlineTaskMaxHeight + tall.artHeight + ROOM_TOPBAR_PX + ROOM_ART_TOP_CLEARANCE_PX).toBeLessThanOrEqual(
      1000,
    );

    // Short zoomed window: not enough room above Segno for an inline task card -> falls back to popover.
    const short = resolveCompanionRoomLayout({
      rootWidth: 820,
      rootHeight: 500,
      artAspect: SEGNO_ASPECT,
      panelPreferredOpen: false,
      panelOverlayOpen: false,
    });
    expect(short.showArt).toBe(true);
    expect(short.showInlineTasks).toBe(false);
    expect(short.inlineTaskMaxHeight).toBe(0);
  });

  it("respects illustration height caps on very tall windows and wide rail sizing", () => {
    const huge = resolveCompanionRoomLayout({
      rootWidth: 3200,
      rootHeight: 2000,
      artAspect: SEGNO_ASPECT,
      panelPreferredOpen: false,
      panelOverlayOpen: false,
    });
    expect(huge.artHeight).toBe(ROOM_ART_MAX_PX);
    expect(huge.railWidth).toBe(ROOM_RAIL_WIDE_PX);
    expect(huge.artHeight).toBeLessThan(2000 * ROOM_ART_SHARE);
  });
});
