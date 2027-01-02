import { describe, expect, it } from "vite-plus/test";

import { themeColorContrastRatio } from "@t3tools/shared/mobileTheme";
import { parseColor, roomBubbleColors, roomChatAccent, rubatoFaintInk, SENT_CONTRAST, SENT_FOREGROUND, sentBubbleColor, toOklch, whiteContrast } from "./roomColors";

const linear = (hex: string) =>
  parseColor(hex)!.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));

describe("companion chat colors", () => {
  const defaults = { sent: sentBubbleColor("#6dc9d3"), sentText: SENT_FOREGROUND, received: "#eeeeee", receivedText: "#222222" };

  it("preserves every default for unset, reset and wallpaper-only themes", () => {
    expect(roomBubbleColors(defaults)).toBe(defaults);
    expect(roomBubbleColors(defaults, null)).toBe(defaults);
    expect(roomBubbleColors(defaults, { wallpaper: "wall.jpg" })).toEqual(defaults);
    expect(roomBubbleColors(defaults, { sentBubble: "var(--desktop-only)" })).toEqual(defaults);
  });

  it("uses the exact paired colors for each side and adjusts only unspecified ink", () => {
    const custom = { sentBubble: "#eadbff", sentBubbleText: "#271144", receivedBubble: "#112244", receivedBubbleText: "#e3f0ff" };
    expect(roomBubbleColors(defaults, custom)).toEqual({
      sent: custom.sentBubble, sentText: custom.sentBubbleText,
      received: custom.receivedBubble, receivedText: custom.receivedBubbleText,
    });
    const partial = roomBubbleColors(defaults, { sentBubble: custom.sentBubble, receivedBubble: custom.receivedBubble });
    expect(themeColorContrastRatio(partial.sent, partial.sentText)).toBeGreaterThanOrEqual(SENT_CONTRAST);
    expect(themeColorContrastRatio(partial.received, partial.receivedText)).toBeGreaterThanOrEqual(SENT_CONTRAST);
  });

  it("uses the accent for send and as the sent fill unless the bubble has its own color", () => {
    const accent = "#eadbff";
    const bubble = roomBubbleColors(defaults, { accent });
    expect(bubble.sent).toBe(accent);
    expect(bubble.received).toBe(defaults.received);
    expect(themeColorContrastRatio(bubble.sent, bubble.sentText)).toBeGreaterThanOrEqual(SENT_CONTRAST);
    const custom = { accent, sentBubble: "#271144", sentBubbleText: "#eeeeee" };
    expect(roomBubbleColors(defaults, custom)).toMatchObject({ sent: custom.sentBubble, sentText: custom.sentBubbleText });
    const colors = roomChatAccent(custom.accent, SENT_FOREGROUND)!;
    expect(colors.sendColor).toBe(accent);
    expect(themeColorContrastRatio(colors.tint, SENT_FOREGROUND)).toBeGreaterThanOrEqual(SENT_CONTRAST);
    expect(roomChatAccent("var(--desktop-only)", SENT_FOREGROUND)).toBeUndefined();
  });
});

describe("the person's bubble color", () => {
  it("deepens a light accent until white words read, keeping its hue", () => {
    // Ocean's dark accent (oklch 0.79 0.105 200) as the phone's theme hands it over.
    const ocean = "#6dc9d3";
    const bubble = sentBubbleColor(ocean);
    expect(whiteContrast(linear(bubble))).toBeGreaterThanOrEqual(SENT_CONTRAST);
    // Not deeper than it needs: a step lighter would no longer read.
    expect(whiteContrast(linear(bubble))).toBeLessThan(SENT_CONTRAST + 0.4);
    expect(Math.abs(toOklch(parseColor(bubble)!)[2] - toOklch(parseColor(ocean)!)[2])).toBeLessThan(6);
  });

  it("keeps an accent that is already deep enough", () => {
    expect(sentBubbleColor("#1d4ed8")).toBe("#1d4ed8");
  });

  it("gives a monochrome theme a grey that white words read on", () => {
    const ink = sentBubbleColor("rgb(252, 251, 253)");
    expect(whiteContrast(linear(ink))).toBeGreaterThanOrEqual(SENT_CONTRAST);
    expect(toOklch(parseColor(ink)!)[1]).toBeLessThan(0.02);
  });

  it("reads the theme's color forms", () => {
    expect(parseColor("#fff")).toEqual([1, 1, 1]);
    expect(parseColor("rgba(255, 0, 0, 0.5)")).toEqual([1, 0, 0]);
    expect(parseColor("oklch(0.5 0.1 200)")).toBeNull();
  });
});

describe("the spoken-message underline", () => {
  it("is the ink at a faint alpha", () => {
    expect(rubatoFaintInk("#ffffff")).toBe("rgba(255, 255, 255, 0.18)");
    expect(rubatoFaintInk("rgb(10, 20, 30)", 0.1)).toBe("rgba(10, 20, 30, 0.1)");
    expect(rubatoFaintInk("not a color")).toBe("not a color");
  });
});
