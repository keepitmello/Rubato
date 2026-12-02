import { describe, expect, it } from "vite-plus/test";
import {
  getContextRingImageSource,
  normalizeRingDisplayPercent,
  parseColorRgba,
} from "./contextRingImage";

function decodeDataUri(uri: string): Uint8Array {
  const prefix = "data:image/png;base64,";
  expect(uri.startsWith(prefix)).toBe(true);
  return Uint8Array.from(Buffer.from(uri.slice(prefix.length), "base64"));
}

describe("contextRingImage", () => {
  it("parses hex and rgba colors", () => {
    expect(parseColorRgba("#ef4444")).toEqual([239, 68, 68, 1]);
    expect(parseColorRgba("#fff")).toEqual([255, 255, 255, 1]);
    expect(parseColorRgba("rgba(239, 68, 68, 0.35)")).toEqual([239, 68, 68, 0.35]);
  });

  it("normalizes low non-zero percentages to at least 3%", () => {
    expect(normalizeRingDisplayPercent(0)).toBe(0);
    expect(normalizeRingDisplayPercent(0.4)).toBe(3);
    expect(normalizeRingDisplayPercent(42.6)).toBe(43);
    expect(normalizeRingDisplayPercent(140)).toBe(100);
  });

  it("produces a valid 60x60 @3x RGBA PNG data URI and caches identical inputs", () => {
    const first = getContextRingImageSource(45, "#111111", "rgba(0, 0, 0, 0.2)");
    const second = getContextRingImageSource(45.2, "#111111", "rgba(0, 0, 0, 0.2)");
    expect(first).toBe(second);
    expect(first.width).toBe(20);
    expect(first.height).toBe(20);
    expect(first.scale).toBe(3);

    const bytes = decodeDataUri(first.uri);
    // PNG signature
    expect(Array.from(bytes.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    // IHDR width=60, height=60, depth=8, colorType=6 (RGBA)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(view.getUint32(16)).toBe(60);
    expect(view.getUint32(20)).toBe(60);
    expect(bytes[24]).toBe(8);
    expect(bytes[25]).toBe(6);
    // IEND at the end
    expect(Buffer.from(bytes.slice(bytes.length - 8, bytes.length - 4)).toString("ascii")).toBe("IEND");
  });

  it("produces distinct PNGs for different fill percentages and cold state", () => {
    const empty = getContextRingImageSource(0, "#111111", "#cccccc");
    const half = getContextRingImageSource(50, "#111111", "#cccccc");
    const cold = getContextRingImageSource(50, "#ef4444", "rgba(239, 68, 68, 0.35)");
    expect(empty.uri).not.toBe(half.uri);
    expect(half.uri).not.toBe(cold.uri);
  });
});
