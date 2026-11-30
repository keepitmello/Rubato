#!/usr/bin/env python3
"""A companion's sidebar line icon, the vector half (line-icon.mjs draws the strip first).

  accent <picture>          the picture's own colour, muted, for the icon's one accent stroke: "#rrggbb"
  trace <strip> <accent>    the third icon of a drawn strip as a 24x24 SVG on stdout

The strip is anchor-strip.png redrawn by the image model: Lucide's House and Folders on the left
keep the stroke weight, the companion's head is the third icon (x >= 950). Its black outline
becomes currentColor, so the icon follows the text colour; the accent keeps its colour.
Run with uv: uv run --with numpy --with opencv-python-headless --with pillow python vectorize.py ...
"""

import colorsys
import sys

import cv2
import numpy as np
from PIL import Image

# Segno's violet, for a picture with no colour of its own.
FALLBACK_ACCENT = "#8b68a8"
# The second icon (Folders) ends near x = 910 in the 1536 x 1024 strip.
CROP_X = 950


def on_white(path: str):
    """The image as RGB, with any transparency laid over white: the model may draw on a transparent canvas."""
    img = Image.open(path).convert("RGBA")
    white = Image.new("RGBA", img.size, (255, 255, 255, 255))
    return Image.alpha_composite(white, img).convert("RGB")


def hex_to_rgb(value: str):
    value = value.lstrip("#")
    return np.array([int(value[i:i + 2], 16) for i in (0, 2, 4)], dtype=np.float32)


def accent_of(picture_path: str) -> str:
    """The most present saturated hue, as a soft mid-tone that reads on dark and light bars."""
    img = on_white(picture_path).resize((96, 96))
    arr = np.asarray(img, dtype=np.float32) / 255.0
    hsv = cv2.cvtColor((arr * 255).astype(np.uint8), cv2.COLOR_RGB2HSV).reshape(-1, 3).astype(np.float32)
    hue, sat, val = hsv[:, 0] * 2.0, hsv[:, 1] / 255.0, hsv[:, 2] / 255.0
    vivid = (sat > 0.3) & (val > 0.3) & (val < 0.97)
    if vivid.sum() < 40:
        return FALLBACK_ACCENT
    bins = (hue[vivid] // 15).astype(int) % 24
    weights = sat[vivid]
    top = int(np.argmax(np.bincount(bins, weights=weights, minlength=24)))
    chosen = arr.reshape(-1, 3)[vivid][bins == top]
    h, _, s = colorsys.rgb_to_hls(*np.median(chosen, axis=0))
    r, g, b = colorsys.hls_to_rgb(h, 0.58, min(max(s, 0.3), 0.45))
    return "#{:02x}{:02x}{:02x}".format(round(r * 255), round(g * 255), round(b * 255))


def masks(strip_path: str, accent: str):
    arr = np.asarray(on_white(strip_path), dtype=np.float32)[:, CROP_X:, :]
    bright = arr.mean(axis=2)
    ys, xs = np.where(bright < 235)
    if len(xs) == 0:
        raise SystemExit("the strip has no third icon")
    pad = 8
    x0, x1 = max(0, xs.min() - pad), min(arr.shape[1], xs.max() + pad)
    y0, y1 = max(0, ys.min() - pad), min(arr.shape[0], ys.max() + pad)
    sub = arr[y0:y1, x0:x1]
    sub_bright = sub.mean(axis=2)
    spread = sub.max(axis=2) - sub.min(axis=2)
    near_accent = np.linalg.norm(sub - hex_to_rgb(accent), axis=2) < 90
    is_accent = near_accent & (spread > 25) & (sub_bright < 235)
    is_dark = (sub_bright < 165) & ~is_accent
    return (sub.shape[1], sub.shape[0]), is_dark, is_accent


def contours_to_path(mask, scale: float, ox: float, oy: float) -> str:
    u8 = cv2.GaussianBlur(mask.astype(np.uint8) * 255, (5, 5), 0)
    _, thresh = cv2.threshold(u8, 127, 255, cv2.THRESH_BINARY)
    contours, hierarchy = cv2.findContours(thresh, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
    if hierarchy is None:
        return ""
    paths = []
    for contour in contours:
        if cv2.contourArea(contour) < 25:
            continue
        pts = cv2.approxPolyDP(contour, 1.8, True)[:, 0, :]
        if len(pts) < 3:
            continue
        coords = [(ox + x * scale, oy + y * scale) for x, y in pts]
        n = len(coords)
        parts = [f"M{(coords[-1][0] + coords[0][0]) / 2:.2f} {(coords[-1][1] + coords[0][1]) / 2:.2f}"]
        for i in range(n):
            cx, cy = coords[i]
            nx, ny = coords[(i + 1) % n]
            parts.append(f"Q{cx:.2f} {cy:.2f} {(cx + nx) / 2:.2f} {(cy + ny) / 2:.2f}")
        parts.append("Z")
        paths.append("".join(parts))
    return " ".join(paths)


def trace(strip_path: str, accent: str) -> str:
    (w, h), is_dark, is_accent = masks(strip_path, accent)
    scale = 21.6 / max(w, h)
    ox = (24.0 - w * scale) / 2.0
    oy = (24.0 - h * scale) / 2.0 + 0.5
    dark = contours_to_path(is_dark, scale, ox, oy)
    if not dark:
        raise SystemExit("the third icon has no outline to trace")
    accent_d = contours_to_path(is_accent, scale, ox, oy)
    lines = [
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" '
        'stroke="currentColor" stroke-width="0.45" stroke-linecap="round" stroke-linejoin="round">',
        f'  <path fill-rule="evenodd" d="{dark}" />',
    ]
    if accent_d:
        lines.append(f'  <path fill-rule="evenodd" fill="{accent}" stroke="{accent}" d="{accent_d}" />')
    lines.append("</svg>")
    return "\n".join(lines) + "\n"


def main(argv):
    if len(argv) == 3 and argv[1] == "accent":
        print(accent_of(argv[2]))
    elif len(argv) == 4 and argv[1] == "trace":
        sys.stdout.write(trace(argv[2], argv[3]))
    else:
        raise SystemExit(__doc__)


if __name__ == "__main__":
    main(sys.argv)
