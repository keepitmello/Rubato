// Renders the header context-usage ring to a cached @3x RGBA PNG data URI so iOS
// can display it inside a native Toolbar.Button (UIBarButtonItem with primaryAction)
// instead of a Toolbar.Custom Pressable inside UINavigationBar.

export interface ContextRingImageSource {
  readonly uri: string;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
}

const POINT_SIZE = 20;
const SCALE = 3;
const PIXEL_SIZE = POINT_SIZE * SCALE; // 60x60 px
const VIEWBOX = 24;
const PX_PER_UNIT = PIXEL_SIZE / VIEWBOX; // 2.5
const RADIUS_PX = 9.25 * PX_PER_UNIT;
const HALF_STROKE_PX = (2.75 * PX_PER_UNIT) / 2;
const TWO_PI = Math.PI * 2;
const MAX_CACHE_ENTRIES = 256;

const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

type Rgba = readonly [number, number, number, number];

export function parseColorRgba(color: string): Rgba {
  const trimmed = color.trim();
  if (trimmed.startsWith("#")) {
    const hex = trimmed.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = Number.parseInt(hex[0]! + hex[0]!, 16);
      const g = Number.parseInt(hex[1]! + hex[1]!, 16);
      const b = Number.parseInt(hex[2]! + hex[2]!, 16);
      const a = hex.length === 4 ? Number.parseInt(hex[3]! + hex[3]!, 16) / 255 : 1;
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && Number.isFinite(a)) {
        return [r, g, b, a];
      }
    } else if (hex.length === 6 || hex.length === 8) {
      const r = Number.parseInt(hex.slice(0, 2), 16);
      const g = Number.parseInt(hex.slice(2, 4), 16);
      const b = Number.parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1;
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && Number.isFinite(a)) {
        return [r, g, b, a];
      }
    }
  }
  const rgbMatch = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(trimmed);
  if (rgbMatch) {
    const r = Math.max(0, Math.min(255, Math.round(Number(rgbMatch[1]))));
    const g = Math.max(0, Math.min(255, Math.round(Number(rgbMatch[2]))));
    const b = Math.max(0, Math.min(255, Math.round(Number(rgbMatch[3]))));
    const a = rgbMatch[4] === undefined ? 1 : Math.max(0, Math.min(1, Number(rgbMatch[4])));
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && Number.isFinite(a)) {
      return [r, g, b, a];
    }
  }
  return [128, 128, 128, 1];
}

function crc32(bytes: Uint8Array, start: number, length: number): number {
  let crc = 0xffffffff;
  for (let i = start; i < start + length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]!) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function writeU32BE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >>> 24) & 0xff;
  target[offset + 1] = (value >>> 16) & 0xff;
  target[offset + 2] = (value >>> 8) & 0xff;
  target[offset + 3] = value & 0xff;
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  writeU32BE(chunk, 0, data.length);
  chunk[4] = type.charCodeAt(0);
  chunk[5] = type.charCodeAt(1);
  chunk[6] = type.charCodeAt(2);
  chunk[7] = type.charCodeAt(3);
  chunk.set(data, 8);
  writeU32BE(chunk, 8 + data.length, crc32(chunk, 4, 4 + data.length));
  return chunk;
}

function encodeBase64(bytes: Uint8Array): string {
  let out = "";
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i]!;
    const b1 = i + 1 < len ? bytes[i + 1]! : 0;
    const b2 = i + 2 < len ? bytes[i + 2]! : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_CHARS[(triplet >>> 18) & 0x3f]!;
    out += BASE64_CHARS[(triplet >>> 12) & 0x3f]!;
    out += i + 1 < len ? BASE64_CHARS[(triplet >>> 6) & 0x3f]! : "=";
    out += i + 2 < len ? BASE64_CHARS[triplet & 0x3f]! : "=";
  }
  return out;
}

function encodeRgbaPng(width: number, height: number, scanlines: Uint8Array): Uint8Array {
  const ihdr = new Uint8Array(13);
  writeU32BE(ihdr, 0, width);
  writeU32BE(ihdr, 4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  // One stored DEFLATE block fits even the widest icon (ring + "99+").
  const rawLen = scanlines.length;
  const zlib = new Uint8Array(2 + 5 + rawLen + 4);
  zlib[0] = 0x78;
  zlib[1] = 0x01;
  zlib[2] = 0x01; // BFINAL=1, BTYPE=00 (stored)
  zlib[3] = rawLen & 0xff;
  zlib[4] = (rawLen >>> 8) & 0xff;
  const nlen = ~rawLen & 0xffff;
  zlib[5] = nlen & 0xff;
  zlib[6] = (nlen >>> 8) & 0xff;
  zlib.set(scanlines, 7);
  writeU32BE(zlib, 7 + rawLen, adler32(scanlines));

  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrChunk = makeChunk("IHDR", ihdr);
  const idatChunk = makeChunk("IDAT", zlib);
  const iendChunk = makeChunk("IEND", new Uint8Array(0));

  const png = new Uint8Array(signature.length + ihdrChunk.length + idatChunk.length + iendChunk.length);
  let offset = 0;
  png.set(signature, offset);
  offset += signature.length;
  png.set(ihdrChunk, offset);
  offset += ihdrChunk.length;
  png.set(idatChunk, offset);
  offset += idatChunk.length;
  png.set(iendChunk, offset);
  return png;
}

const ringImageCache = new Map<string, ContextRingImageSource>();

export function formatActiveCount(count = 0): string {
  if (!Number.isInteger(count) || count <= 0) return "";
  return count > 99 ? "99+" : String(count);
}

// Native toolbar images have no text layer. Stroke tabular figures in a 7 × 10 pt
// cell at @3x: start point, then line endpoints or two cubic controls and endpoint.
const ADVANCE = 7;
const COUNT_GAP = 3;
type Point = readonly [number, number];
type Cubic = readonly [number, number, number, number, number, number];
const FIGURES: Record<string, readonly [Point, ...(Point | Cubic)[]]> = {
  "0": [[10.5, 3.5], [1.5, 3.5, 1.5, 26.5, 10.5, 26.5], [19.5, 26.5, 19.5, 3.5, 10.5, 3.5]],
  "1": [[5.5, 8.5], [12, 3.5], [12, 26.5]],
  "2": [[4, 9], [5, 1, 17, 1.5, 17, 9], [17, 12, 15, 14.5, 12, 17.5], [4, 26.5], [17, 26.5]],
  "3": [[4.5, 8], [6, 1, 16.5, 2.5, 16.5, 9], [16.5, 12.5, 14, 14.5, 9, 14.5],
    [14, 14.5, 17.5, 16.5, 17.5, 20.5], [17.5, 28, 5.5, 28.5, 3.5, 22]],
  "4": [[14, 26.5], [14, 3.5], [3, 20], [18, 20]],
  "5": [[16.5, 3.5], [5.5, 3.5], [4.5, 14.5], [10, 10, 17.5, 12.5, 17.5, 19.5],
    [17.5, 28, 6.5, 29, 4, 22.5]],
  "6": [[16, 7], [13, 0, 3.5, 3, 3.5, 16], [3.5, 23, 6, 26.5, 10.5, 26.5],
    [20, 26.5, 20, 12.5, 10.5, 12.5], [6.5, 12.5, 3.5, 15.5, 3.5, 19.5]],
  "7": [[4, 3.5], [17, 3.5], [7, 26.5]],
  "8": [[10.5, 14.5], [2, 14.5, 2, 3.5, 10.5, 3.5], [19, 3.5, 19, 14.5, 10.5, 14.5],
    [1, 14.5, 1, 26.5, 10.5, 26.5], [20, 26.5, 20, 14.5, 10.5, 14.5]],
  "9": [[5, 23], [8, 30, 17.5, 27, 17.5, 14], [17.5, 7, 15, 3.5, 10.5, 3.5],
    [1, 3.5, 1, 17.5, 10.5, 17.5], [14.5, 17.5, 17.5, 14.5, 17.5, 10.5]],
  "+": [[4, 15], [17, 15], [10.5, 15], [10.5, 8.5], [10.5, 21.5]],
};

function drawCount(scanlines: Uint8Array, stride: number, count: string, [r, g, b, a]: Rgba) {
  const radius = 2.2; // semibold, in @3x pixels
  let left = PIXEL_SIZE + COUNT_GAP * SCALE;
  const top = PIXEL_SIZE / 4;
  for (const digit of count) {
    const [start, ...segments] = FIGURES[digit]!;
    let [x, y] = start;
    // Distance to a finite segment gives round caps and joins. Max coverage
    // keeps overlaps the same weight as the rest of the stroke.
    function lineTo(endX: number, endY: number) {
      const dx = endX - x, dy = endY - y;
      const lengthSquared = dx * dx + dy * dy;
      for (let j = Math.floor(Math.min(y, endY) - radius); j < Math.max(y, endY) + radius; j++) {
        for (let i = Math.floor(Math.min(x, endX) - radius); i < Math.max(x, endX) + radius; i++) {
          const u = i + 0.5 - x, v = j + 0.5 - y;
          const t = Math.max(0, Math.min(1, (u * dx + v * dy) / lengthSquared));
          const coverage = radius + 0.5 - Math.hypot(u - t * dx, v - t * dy);
          if (coverage <= 0) continue;
          const px = (top + j) * stride + 1 + (left + i) * 4;
          scanlines[px] = r;
          scanlines[px + 1] = g;
          scanlines[px + 2] = b;
          scanlines[px + 3] = Math.max(scanlines[px + 3]!, Math.round(255 * a * Math.min(1, coverage)));
        }
      }
      x = endX;
      y = endY;
    }
    for (const segment of segments) {
      if (segment.length === 2) {
        lineTo(segment[0], segment[1]);
        continue;
      }
      const [cx, cy, ex, ey, endX, endY] = segment;
      const startX = x, startY = y;
      for (let step = 1; step <= 12; step++) {
        const t = step / 12, s = 1 - t;
        lineTo(
          s ** 3 * startX + 3 * s * s * t * cx + 3 * s * t * t * ex + t ** 3 * endX,
          s ** 3 * startY + 3 * s * s * t * cy + 3 * s * t * t * ey + t ** 3 * endY,
        );
      }
    }
    left += ADVANCE * SCALE;
  }
}

/** Quantize display percent to integer 0 or 3..100 for stable caching. */
export function normalizeRingDisplayPercent(clampedPercent: number): number {
  if (!Number.isFinite(clampedPercent) || clampedPercent <= 0) return 0;
  return Math.min(100, Math.max(3, Math.round(clampedPercent)));
}

export function getContextRingImageSource(
  displayPercent: number,
  ringColor: string,
  trackColor: string,
  activeCount?: number,
  countColor = ringColor,
): ContextRingImageSource {
  const quantized = normalizeRingDisplayPercent(displayPercent);
  const count = formatActiveCount(activeCount);
  const cacheKey = `${quantized}|${ringColor}|${trackColor}|${count}|${count ? countColor : ""}`;
  const cached = ringImageCache.get(cacheKey);
  if (cached) return cached;

  const [rr, rg, rb, ra] = parseColorRgba(ringColor);
  const [tr, tg, tb, ta] = parseColorRgba(trackColor);
  const sweep = (quantized / 100) * TWO_PI;
  const startX = 0;
  const startY = -RADIUS_PX;
  const endX = RADIUS_PX * Math.sin(sweep);
  const endY = -RADIUS_PX * Math.cos(sweep);
  const center = PIXEL_SIZE / 2;
  const width = POINT_SIZE + (count ? COUNT_GAP + count.length * ADVANCE : 0);
  const stride = 1 + width * SCALE * 4;
  const scanlines = new Uint8Array(PIXEL_SIZE * stride);

  for (let y = 0; y < PIXEL_SIZE; y++) {
    const rowStart = y * stride;
    scanlines[rowStart] = 0; // filter type None
    const dy = y + 0.5 - center;
    for (let x = 0; x < PIXEL_SIZE; x++) {
      const dx = x + 0.5 - center;
      const r = Math.hypot(dx, dy);
      const distCircle = Math.abs(r - RADIUS_PX);

      const trackCov = Math.max(0, Math.min(1, HALF_STROKE_PX + 0.5 - distCircle));
      let arcCov = 0;
      if (quantized >= 100) {
        arcCov = trackCov;
      } else if (quantized > 0) {
        // Angle clockwise from 12 o'clock (0, -1) in [0, 2pi).
        let theta = Math.atan2(dx, -dy);
        if (theta < 0) theta += TWO_PI;
        const distArc =
          theta <= sweep
            ? distCircle
            : Math.min(Math.hypot(dx - startX, dy - startY), Math.hypot(dx - endX, dy - endY));
        arcCov = Math.max(0, Math.min(1, HALF_STROKE_PX + 0.5 - distArc));
      }

      const srcA = arcCov * ra;
      const dstA = trackCov * ta;
      const outA = srcA + dstA * (1 - srcA);
      if (outA <= 0) continue;

      const px = rowStart + 1 + x * 4;
      scanlines[px] = Math.round((rr * srcA + tr * dstA * (1 - srcA)) / outA);
      scanlines[px + 1] = Math.round((rg * srcA + tg * dstA * (1 - srcA)) / outA);
      scanlines[px + 2] = Math.round((rb * srcA + tb * dstA * (1 - srcA)) / outA);
      scanlines[px + 3] = Math.round(outA * 255);
    }
  }

  if (count) drawCount(scanlines, stride, count, parseColorRgba(countColor));
  const png = encodeRgbaPng(width * SCALE, PIXEL_SIZE, scanlines);
  const source: ContextRingImageSource = {
    uri: `data:image/png;base64,${encodeBase64(png)}`,
    width,
    height: POINT_SIZE,
    scale: SCALE,
  };
  if (ringImageCache.size >= MAX_CACHE_ENTRIES) {
    ringImageCache.clear();
  }
  ringImageCache.set(cacheKey, source);
  return source;
}
