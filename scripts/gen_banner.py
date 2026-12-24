#!/usr/bin/env python3
"""Generate README banner proposals for hermes-token-stats.

Nous-Research / classical-statue design language: halftone dots, serif
display or condensed caps, mono micro-labels, amber accent from the
existing token-stats icon (#f5c451).

The statue lives in a full-bleed right-hand panel (420x560), so the
photo crop edges are panel edges - no cut-out seams.

Statue motifs (Wikimedia Commons, both CC0 - see docs/banner-src/CREDITS.md):
  apollo-belvedere-cc0.jpg  Apollo Belvedere, Vatican Museums
  fortuna-cc0.jpg           Fortuna inv. 2244, Museo Chiaramonti (cornucopia = abundance)

Output (docs/):
  banner.png                            SHIPPED README banner (= variant D)
  banner-proposal-a-marble-light.png    cream paper, ink dots, Apollo
  banner-proposal-b-nocturne-dark.png   near-black, cream dots, Apollo
  banner-proposal-c-ledger-cards.png    cream paper + live stat cards, Fortuna
  banner-proposal-d-nous-blue.png       electric blue duotone, condensed caps
Only docs/banner.png is tracked - the proposals are scratch for design review.

Usage: python3 scripts/gen_banner.py [--statue-dir DIR] [--out-dir DIR]
"""
import argparse
import math
import os

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, "docs")

W, H = 1400, 560
S = 2  # supersampling factor (drawn at 2x, downscaled at the end)

CREAM = (242, 237, 227)
INK = (26, 24, 20)
AMBER = (245, 196, 81)
AMBER_DEEP = (190, 126, 22)  # amber for text/bars on cream paper
BG_DARK = (17, 16, 14)
NOUS_BLUE = (10, 16, 255)
NOUS_WHITE = (244, 242, 255)

PANEL_X = 940          # left edge of the statue panel
PANEL_W, PANEL_H = W - PANEL_X, H

FONTS = {
    "serif_b": "/usr/share/fonts/opentype/urw-base35/P052-Bold.otf",
    "serif": "/usr/share/fonts/opentype/urw-base35/P052-Roman.otf",
    "sans": "/usr/share/fonts/truetype/lato/Lato-Regular.ttf",
    "sans_m": "/usr/share/fonts/truetype/lato/Lato-Medium.ttf",
    "sans_b": "/usr/share/fonts/truetype/lato/Lato-Black.ttf",
    "cond_b": "/usr/share/fonts/truetype/dejavu/DejaVuSansCondensed-Bold.ttf",
    "mono": "/usr/share/fonts/opentype/urw-base35/NimbusMonoPS-Regular.otf",
    "mono_b": "/usr/share/fonts/opentype/urw-base35/NimbusMonoPS-Bold.otf",
}


def F(name, size):
    return ImageFont.truetype(FONTS[name], int(round(size * S)))


# --------------------------------------------------------------------------
# statue -> halftone panel
# --------------------------------------------------------------------------
def tone_from_photo(path: str, crop_frac, out_w: int, out_h: int) -> np.ndarray:
    """Grayscale tone 0..1 (1 = bright marble) of a museum statue photo."""
    im = Image.open(path).convert("L")
    w, h = im.size
    x0, y0, x1, y1 = crop_frac
    im = im.crop((int(x0 * w), int(y0 * h), int(x1 * w), int(y1 * h)))
    im = im.resize((out_w, out_h), Image.LANCZOS)
    a = np.asarray(im, dtype=np.float32)
    lo, hi = np.percentile(a, 2), np.percentile(a, 98)
    t = np.clip((a - lo) / max(hi - lo, 1.0), 0, 1)
    # gentle clarity (keeps brow / nose / fold edges readable in the dot screen)
    blur = np.asarray(
        Image.fromarray((t * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(2.5)),
        dtype=np.float32) / 255.0
    t = np.clip(t + 0.45 * (t - blur), 0, 1)
    # slight smoothing: kills photo grain in the museum wall -> clean dot field
    return np.asarray(
        Image.fromarray((t * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.4)),
        dtype=np.float32) / 255.0


def halftone_layer(tone: np.ndarray, cell: float, dark: bool, ink,
                   coverage=None, angle=45.0) -> Image.Image:
    """Circular-dot halftone on a 45 deg screen, supersampled layer.

    coverage(t) -> target ink fraction (0..1); dot radius is derived from the
    area (r = cell/sqrt(pi) * sqrt(p)) so tonality is a straight ramp instead
    of the crushed linear-radius look. dark=False = ink on paper (dense dots
    in the shadows); dark=True = light dots on a dark ground (dense on lit
    marble).
    """
    h, w = tone.shape
    Wp, Hp = w * S, h * S
    layer = Image.new("RGBA", (Wp, Hp), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    cx, cy = Wp / 2.0, Hp / 2.0
    cellp = cell * S
    a = math.radians(angle)
    ca, sa = math.cos(a), math.sin(a)
    n = int(math.hypot(Wp, Hp) / 2.0 / cellp) + 2
    fill = tuple(ink) + (255,)
    for j in range(-n, n + 1):
        gy = j * cellp
        for i in range(-n, n + 1):
            gx = i * cellp
            x = cx + gx * ca - gy * sa
            y = cy + gx * sa + gy * ca
            if not (0 <= x < Wp and 0 <= y < Hp):
                continue
            t = float(tone[min(h - 1, int(y / S)), min(w - 1, int(x / S))])
            p = float(coverage(t))
            p = min(0.98, max(0.0, p))
            r = cellp * 0.564 * math.sqrt(p)
            if r > 0.45:
                d.ellipse((x - r, y - r, x + r, y + r), fill=fill)
    return layer


def cov_light(t: float) -> float:
    """Ink coverage on cream paper: dense in shadow, light on lit marble.

    Expands the upper tone range (marble highlights) so facial planes still
    read as dot gradients on paper - straight linear coverage washes the lit
    face out to blank paper.
    """
    k = min(1.0, max(0.0, (t - 0.45) / 0.55))
    return min(0.97, max(0.02, 0.93 - 0.86 * k))


def cov_dark(t: float) -> float:
    """Light-dot coverage on a dark ground: dense on lit marble, dark wall."""
    k = min(1.0, max(0.0, (t - 0.26) / 0.74))
    return min(0.84, 0.02 + 0.88 * (k ** 1.35))


def statue_panel(canvas: Image.Image, statue_dir: str, name: str, crop,
                 dark: bool, ink, cell=2.4, alpha=255, coverage=None,
                 mirror=True):
    tone = tone_from_photo(os.path.join(statue_dir, name), crop, PANEL_W, PANEL_H)
    if mirror:  # busts look into the copy, not out of the banner
        tone = tone[:, ::-1]
    layer = halftone_layer(tone, cell, dark, ink,
                           coverage or (cov_dark if dark else cov_light))
    if alpha < 255:
        al = layer.split()[3].point(lambda p: p * alpha // 255)
        layer.putalpha(al)
    canvas.alpha_composite(layer, dest=(PANEL_X * S, 0))


# --------------------------------------------------------------------------
# background + text vector helpers (coordinates in FINAL px, canvas is S-scaled)
# --------------------------------------------------------------------------
def paper_bg(base, vignette=40, dark_vignette=False, left_w=None):
    arr = np.zeros((H * S, W * S, 3), dtype=np.float32)
    arr[:, :] = base
    rng = np.random.default_rng(7)
    noise = rng.normal(0, 2.4, (H * S, W * S, 1))
    arr = np.clip(arr + noise, 0, 255)
    img = Image.fromarray(arr.astype(np.uint8), "RGB").convert("RGBA")
    v = Image.new("L", (W * S, H * S), 0)
    dv = ImageDraw.Draw(v)
    dv.ellipse((-W * S * 0.30, -H * S * 0.75, W * S * 1.28, H * S * 1.75), fill=255)
    v = v.filter(ImageFilter.GaussianBlur(140 * S))
    shade_color = (0, 0, 0, 110 if dark_vignette else vignette)
    shade = Image.new("RGBA", (W * S, H * S), shade_color)
    return Image.composite(img, Image.alpha_composite(img, shade), v)


def P(x, y):
    return (x * S, y * S)


def tracked(d, xy, text, font, fill, tracking=0.0):
    x, y = xy
    for ch in text:
        d.text((x, y), ch, font=font, fill=fill)
        x += font.getlength(ch) + tracking * S
    return x


def tracked_width(text, font, tracking=0.0):
    if not text:
        return 0.0
    return sum(font.getlength(c) for c in text) + tracking * S * (len(text) - 1)


def draw_icon_badge(d, x, y, size, dark=False, ink=None, accent=None):
    """Small vector badge: open book + rising amber step line (README motif)."""
    ink = ink if ink is not None else (CREAM if dark else INK)
    accent = accent if accent is not None else AMBER
    box = (x * S, y * S, (x + size) * S, (y + size) * S)
    d.rounded_rectangle(box, radius=13 * S, outline=ink, width=int(2.4 * S))
    k = size / 24.0

    def pt(ux, uy):
        return ((x + ux * k) * S, (y + uy * k) * S)

    for poly in ([pt(5.2, 6.6), pt(11.5, 8.3), pt(11.5, 19.2), pt(5.2, 17.5)],
                 [pt(18.8, 6.6), pt(12.5, 8.3), pt(12.5, 19.2), pt(18.8, 17.5)]):
        d.line(poly + [poly[0]], fill=ink, width=int(2.2 * S), joint="curve")
    pts = [pt(7.0, 14.4), pt(9.7, 11.4), pt(12.2, 13.5), pt(15.6, 9.6)]
    d.line(pts, fill=accent, width=int(2.6 * S), joint="curve")
    r = 1.7 * S
    d.ellipse((pts[-1][0] - r, pts[-1][1] - r, pts[-1][0] + r, pts[-1][1] + r), fill=accent)


def draw_pills(d, x, y, labels, ink):
    f = F("mono", 13)
    tr = 1.5
    hgt = 36
    pad = 17
    gap = 12
    cur = x
    for lab in labels:
        tw = tracked_width(lab, f, tr) / S
        w = tw + pad * 2
        d.rounded_rectangle((cur * S, y * S, (cur + w) * S, (y + hgt) * S),
                            radius=hgt * S / 2, outline=ink, width=int(1.6 * S))
        tracked(d, ((cur + pad) * S, (y + 11) * S), lab, f, ink, tr)
        cur += w + gap


# --------------------------------------------------------------------------
# shared editorial text block (left column, x 76 .. 900)
# --------------------------------------------------------------------------
def text_block(canvas, ink, muted, accent, overline_color=None,
               overline="HERMES DESKTOP PLUGIN  ·  TOKEN LEDGER",
               sub=("Per-session token usage, cache hit rate, context fill and cost —",
                    "read live from the local usage ledger."),
               pills=("DESKTOP", "WEBAPP", "SELF-HOSTED"),
               icon_dark=False, icon_ink=None, icon_accent=None,
               rule_alpha=70, footnote=""):
    d = ImageDraw.Draw(canvas)
    draw_icon_badge(d, 76, 58, 66, dark=icon_dark, ink=icon_ink, accent=icon_accent)
    tracked(d, P(160, 82), overline, F("mono", 15),
            overline_color or muted, 2.1)

    f_head = F("serif_b", 112)
    x, y = 74 * S, 152 * S
    w1 = d.textlength("Token ", font=f_head)
    d.text((x, y), "Token", font=f_head, fill=ink)
    d.text((x + w1, y), "Stats", font=f_head, fill=accent)

    f_sub = F("sans", 21)
    d.text(P(76, 306), sub[0], font=f_sub, fill=muted)
    d.text(P(76, 336), sub[1], font=f_sub, fill=muted)

    if pills:
        draw_pills(d, 76, 392, pills, ink)
        d.line((76 * S, 474 * S, 900 * S, 474 * S), fill=tuple(ink) + (rule_alpha,), width=S)
        if footnote:
            tracked(d, P(76, 492), footnote, F("mono", 13), muted, 1.6)
    return canvas


# --------------------------------------------------------------------------
# variants
# --------------------------------------------------------------------------
# panel aspect is 460x560 = 0.82
FORTUNA_PANEL = (0.335, 0.028, 0.615, 0.245)
APOLLO_PANEL = (0.238, 0.055, 0.473, 0.280)


def finish(canvas, rule_color=None):
    d = ImageDraw.Draw(canvas)
    if rule_color:
        d.line((PANEL_X * S, 0, PANEL_X * S, H * S), fill=rule_color, width=int(1.5 * S))
    return canvas


def variant_a(statue_dir):
    """A - Marble & paper: cream, Fortuna panel in ink dots, amber accent."""
    cv = paper_bg(CREAM, vignette=34)
    statue_panel(cv, statue_dir, "apollo-belvedere-cc0.jpg", APOLLO_PANEL, dark=False, ink=INK)
    cv = text_block(cv, ink=INK, muted=(80, 74, 64), accent=AMBER_DEEP,
                    overline_color=(92, 84, 72),
                    footnote="v1.4.0  ·  LOCAL LEDGER  ·  MIT")
    return finish(cv, rule_color=(26, 24, 20, 90))


def variant_b(statue_dir):
    """B - Nocturne: dark, Apollo panel in cream dots, amber accent."""
    cv = paper_bg(BG_DARK, dark_vignette=True)
    statue_panel(cv, statue_dir, "apollo-belvedere-cc0.jpg", APOLLO_PANEL, dark=True, ink=CREAM)
    cv = text_block(cv, ink=CREAM, muted=(200, 193, 179), accent=AMBER,
                    overline_color=(176, 168, 154), icon_dark=True,
                    rule_alpha=70,
                    footnote="v1.4.0  ·  LOCAL LEDGER  ·  MIT")
    return finish(cv, rule_color=(242, 237, 227, 60))


def variant_c(statue_dir):
    """C - Ledger cards: cream, lighter statue panel + three live stat cards."""
    cv = paper_bg(CREAM, vignette=34)
    statue_panel(cv, statue_dir, "fortuna-cc0.jpg", FORTUNA_PANEL,
                 dark=False, ink=INK, alpha=170)
    cv = text_block(cv, ink=INK, muted=(92, 86, 76), accent=AMBER_DEEP,
                    overline_color=(120, 112, 100),
                    sub=("Every session, every model, one ledger —",
                         "tokens, cache hits and estimated cost."),
                    pills=None)
    d = ImageDraw.Draw(cv)
    cards = [
        ("TODAY", "4.21M tok", "cache hit 87 %", ("bar", 0.87)),
        ("THIS SESSION", "312K tok", "context 42 %", ("bar", 0.42)),
        ("EST. COST", "€12.40", "312 calls · 6 models", ("mini", [0.35, 0.5, 0.42, 0.7, 0.62, 0.9])),
    ]
    cw, ch, gap = 258, 146, 18
    x0, y = 76, 388
    for title, val, sub, viz in cards:
        d.rounded_rectangle((x0 * S, y * S, (x0 + cw) * S, (y + ch) * S),
                            radius=10 * S, fill=(247, 243, 234),
                            outline=(26, 24, 20), width=int(1.6 * S))
        d.ellipse(((x0 + 18) * S, (y + 20) * S, (x0 + 29) * S, (y + 31) * S), fill=AMBER_DEEP)
        d.text(((x0 + 38) * S, (y + 15) * S), title, font=F("mono_b", 12), fill=INK)
        d.text(((x0 + 18) * S, (y + 46) * S), val, font=F("sans_b", 26), fill=INK)
        d.text(((x0 + 18) * S, (y + 82) * S), sub, font=F("mono", 11.5), fill=(104, 97, 86))
        if viz[0] == "bar":
            ty = y + 106
            d.rounded_rectangle(((x0 + 18) * S, ty * S, (x0 + cw - 18) * S, (ty + 7) * S),
                                radius=3.5 * S, fill=(26, 24, 20, 34))
            d.rounded_rectangle(((x0 + 18) * S, ty * S,
                                 (x0 + 18 + (cw - 36) * viz[1]) * S, (ty + 7) * S),
                                radius=3.5 * S, fill=AMBER_DEEP)
        else:
            vals = viz[1]
            base = y + 132
            bw = 12
            x = x0 + 18
            for v in vals:
                hh = 6 + v * 18
                d.rounded_rectangle((x * S, (base - hh) * S, (x + bw) * S, base * S),
                                    radius=2 * S, fill=AMBER_DEEP if v == max(vals) else (26, 24, 20, 150))
                x += bw + 7
        x0 += cw + gap
    return finish(cv, rule_color=(26, 24, 20, 90))


def variant_d(statue_dir):
    """D - Nous blue: electric ultramarine duotone, condensed caps wordmark."""
    cv = paper_bg(NOUS_BLUE, dark_vignette=True)
    statue_panel(cv, statue_dir, "apollo-belvedere-cc0.jpg", APOLLO_PANEL,
                 dark=True, ink=NOUS_WHITE, cell=2.4)
    d = ImageDraw.Draw(cv)
    # no badge box; a small halftone-free mark top-left
    tracked(d, P(76, 78), "HERMES DESKTOP PLUGIN  ·  TOKEN LEDGER", F("mono", 14.5),
            (214, 216, 255), 2.3)
    f = F("cond_b", 150)
    d.text(P(68, 118), "TOKEN", font=f, fill=NOUS_WHITE)
    d.text(P(68, 244), "STATS", font=f, fill=NOUS_WHITE)
    f_sub = F("sans", 21)
    d.text(P(76, 400), "Per-session token usage, cache hit rate, context fill and cost —",
           font=f_sub, fill=(214, 216, 255))
    d.text(P(76, 430), "read live from the local usage ledger.",
           font=f_sub, fill=(214, 216, 255))
    tracked(d, P(76, 492), "DESKTOP  ·  WEBAPP  ·  SELF-HOSTED", F("mono", 13),
            NOUS_WHITE, 2.0)
    return finish(cv, rule_color=(244, 242, 255, 90))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--statue-dir", default=os.path.join(ROOT, "docs", "banner-src"))
    ap.add_argument("--out-dir", default=OUT_DIR)
    a = ap.parse_args()
    os.makedirs(a.out_dir, exist_ok=True)

    out = {
        "banner-proposal-a-marble-light.png": variant_a,
        "banner-proposal-b-nocturne-dark.png": variant_b,
        "banner-proposal-c-ledger-cards.png": variant_c,
        "banner-proposal-d-nous-blue.png": variant_d,
    }
    shipped = "banner-proposal-d-nous-blue.png"   # README banner (docs/banner.png)
    for fname, fn in out.items():
        img = fn(a.statue_dir).convert("RGB").resize((W, H), Image.LANCZOS)
        # adaptive palette (128 colors): halftone dot noise is what makes these
        # PNGs huge - quantizing cuts ~800 KB to ~300 KB at invisible delta
        q = img.quantize(colors=128, method=Image.Quantize.MEDIANCUT,
                         dither=Image.Dither.NONE)
        path = os.path.join(a.out_dir, fname)
        q.save(path, optimize=True)
        print("saved", path, f"{os.path.getsize(path) // 1024} KB")
        if fname == shipped:
            banner = os.path.join(a.out_dir, "banner.png")
            q.save(banner, optimize=True)
            print("saved", banner, f"{os.path.getsize(banner) // 1024} KB")


if __name__ == "__main__":
    main()
