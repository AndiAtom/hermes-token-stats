#!/usr/bin/env python3
"""Generate the README icon in the halftone/Nous style (dotted, cream+ink).

Renders the token-stats motif (open book + rising trend line, see
docs/token-stats-icon.svg) programmatically in grayscale, then applies a
circular-dot halftone screen. Self-contained: PIL only.

Output:
  docs/token-stats-icon-halftone-light.png   (cream paper, ink dots)
  docs/token-stats-icon-halftone-dark.png    (near-black, cream dots)

Usage: python3 scripts/gen_icon_halftone.py [size] [--cell N] [--out-dir DIR]
Defaults: size 256, cell 8 (=> 32 dot columns; survives README display at
96px with ~3px dots — do NOT render finer without testing the downscale).
"""
import argparse
import math
from PIL import Image, ImageDraw, ImageFilter

CREAM = (242, 237, 227)
INK = (26, 24, 20)
BG_DARK = (17, 16, 14)
INK_DARK = CREAM


def draw_motif(size: int) -> Image.Image:
    """Grayscale motif, drawn at 4x supersampling then downscaled.

    Light areas = high L values, dark areas = low. The book is a dark
    mass, the trend line carves through it bright.
    """
    s = size * 4
    img = Image.new("L", (s, s), 0)
    px = img.load()
    # paper: bright, only a whisper of vignette (silhouette must stay dominant)
    c = s / 2
    maxd = math.hypot(c, c)
    for y in range(s):
        for x in range(s):
            d = math.hypot(x - c, y - c) / maxd
            px[x, y] = int(238 - 22 * d * d)
    dr = ImageDraw.Draw(img)

    # unit space: 24x24, open book with margin: pages tilt up toward the
    # spine on BOTH edges (classic open-book silhouette, V top and bottom)
    k = s / 24.0

    def P(*pts):
        return [(x * k, y * k) for x, y in pts]

    book_dark = 38  # dense ink dots later
    # left page: outer edge (3,4.5)->(3,18.5), spine side (12,7)->(12,20.5)
    dr.polygon(P((3, 4.5), (12, 7), (12, 20.5), (3, 18.5)), fill=book_dark)
    # right page: mirrored
    dr.polygon(P((21, 4.5), (12, 7), (12, 20.5), (21, 18.5)), fill=book_dark)
    # slight page shading so the two halves separate
    for y in range(int(4.5 * k), int(20.5 * k)):
        for x in range(int(3 * k), int(12 * k)):
            if 0 <= px[x, y] < 100:
                px[x, y] = min(80, px[x, y] + 12)
        for x in range(int(12 * k), int(21 * k)):
            if 0 <= px[x, y] < 100:
                px[x, y] = min(80, px[x, y] + 12)

    # bright spine gap down the middle: splits the dark mass so the
    # open-book silhouette survives small render sizes (e.g. 96px README)
    dr.line([(12 * k, 7 * k), (12 * k, 20.5 * k)], fill=255,
            width=max(2, int(0.9 * k)))

    # trend line: bright zigzag carving through the book (SVG path scaled)
    pts = P((6.5, 14.5), (9.5, 11.5), (12, 14), (16, 9.5))
    w = max(3, int(2.2 * k))
    dr.line(pts, fill=255, width=w, joint="curve")
    for p in (pts[0], pts[-1]):
        r = w / 2
        dr.ellipse((p[0] - r, p[1] - r, p[0] + r, p[1] + r), fill=255)

    img = img.resize((size, size), Image.LANCZOS)
    return img.filter(ImageFilter.GaussianBlur(0.5))


# --- circular-dot halftone on a 45-degree screen (same math as nousify.py) ---
def halftone(gray: Image.Image, cell: float, dark: bool) -> Image.Image:
    w, h = gray.size
    out = Image.new("RGB", (w, h), BG_DARK if dark else CREAM)
    d = ImageDraw.Draw(out)
    ink = INK_DARK if dark else INK
    cx, cy = w / 2, h / 2
    a = math.radians(45)
    ca, sa = math.cos(a), math.sin(a)
    n = int((math.hypot(w, h) / 2) / cell) + 2
    for j in range(-n, n + 1):
        for i in range(-n, n + 1):
            gx, gy = i * cell, j * cell
            x = cx + gx * ca - gy * sa
            y = cy + gx * sa + gy * ca
            if not (0 <= x < w and 0 <= y < h):
                continue
            v = gray.getpixel((min(w - 1, int(x)), min(h - 1, int(y)))) / 255.0
            r = cell * 0.62 * (1.0 - v)
            if r > 0.3:
                d.ellipse((x - r, y - r, x + r, y + r), fill=ink)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("size", nargs="?", type=int, default=256)
    ap.add_argument("--cell", type=float, default=8.0)
    ap.add_argument("--out-dir", default="docs")
    a = ap.parse_args()

    motif = draw_motif(a.size)
    light = halftone(motif, a.cell, dark=False)
    darkv = halftone(motif, a.cell, dark=True)
    lp = f"{a.out_dir}/token-stats-icon-halftone-light.png"
    dp = f"{a.out_dir}/token-stats-icon-halftone-dark.png"
    light.save(lp)
    darkv.save(dp)
    print(f"saved {lp} and {dp} ({a.size}x{a.size}, cell={a.cell})")


if __name__ == "__main__":
    main()
