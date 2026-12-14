"""Placeholder stills for a promo rough cut: a crossed circle on a dark background with the scene id, its
title and what is still missing, so the timeline shows progress at a glance. Also the small scene label the preview
MP4 lays over real clips.

  .venv/bin/python scripts/promo_placeholder.py card  <out.png> <width> <height> <id> <title> <missing> [<say>]
  .venv/bin/python scripts/promo_placeholder.py label <out.png> <id> <title>
  .venv/bin/python scripts/promo_placeholder.py caption <out.png> <width> <height> <text>
    on-screen text as a transparent full-frame overlay: white bold on a dark pill at ~70 % of the height (inside
    TikTok's safe area); words in CAPITALS and web addresses (like example.com) in the accent colour.
"""
import re
import sys
import textwrap
from PIL import Image, ImageDraw, ImageFont

BG = (28, 31, 32)
ACCENT = (201, 169, 189)
MUTED = (150, 150, 155)
FONTS = ['/System/Library/Fonts/Avenir Next.ttc', '/System/Library/Fonts/HelveticaNeue.ttc', '/System/Library/Fonts/Helvetica.ttc']


AVENIR = {False: 5, True: 0, 'heavy': 8}  # Medium, Bold, Heavy faces of Avenir Next.ttc


def font(size, bold=False):
    for f in FONTS:
        try:
            return ImageFont.truetype(f, size, index=AVENIR[bold] if 'Avenir' in f else (1 if bold else 0))
        except OSError:
            continue
    return ImageFont.load_default()


# Avenir Next has no arrows or symbols (→ ←, ✓, emoji-like marks): those characters are drawn with a fallback font,
# emboldened with a stroke. A missing glyph renders as the .notdef box, so compare against a private-use character.
FALLBACK = '/System/Library/Fonts/Supplemental/Arial Unicode.ttf'
_notdef = {}


def has_glyph(f, ch):
    if ch.isspace():
        return True
    key = (f.path, f.size, getattr(f, 'index', 0))
    if key not in _notdef:
        _notdef[key] = bytes(f.getmask('\ue000'))
    return bytes(f.getmask(ch)) != _notdef[key]


def runs(text, f):
    """Split text into (font, chunk, stroke) runs, switching to the fallback font for glyphs f lacks."""
    fb = None
    out = []
    for ch in text:
        use, stroke = f, 0
        if not has_glyph(f, ch):
            try:
                fb = fb or ImageFont.truetype(FALLBACK, f.size)
                use, stroke = fb, max(1, f.size // 28)
            except OSError:
                pass
        if out and out[-1][0] is use:
            out[-1][1] += ch
        else:
            out.append([use, ch, stroke])
    return out


def text_len(d, text, f):
    return sum(d.textlength(c, font=g) + 2 * st for g, c, st in runs(text, f))


def draw_text(d, xy, text, f, fill):
    x, y = xy
    asc = f.getmetrics()[0]
    for g, c, st in runs(text, f):
        # align baselines across fonts
        d.text((x + st, y + asc - g.getmetrics()[0]), c, font=g, fill=fill, stroke_width=st, stroke_fill=fill)
        x += d.textlength(c, font=g) + 2 * st


def centered(d, y, text, f, fill, width):
    box = d.textbbox((0, 0), text, font=f)
    d.text(((width - (box[2] - box[0])) / 2, y), text, font=f, fill=fill)
    return y + (box[3] - box[1]) + f.size * 0.45


def card(out, w, h, sid, title, missing, say=''):
    im = Image.new('RGB', (w, h), BG)
    d = ImageDraw.Draw(im)
    u = min(w, h)
    r, t = u * 0.26, max(4, int(u * 0.028))
    cx, cy = w / 2, h * 0.36
    d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=ACCENT, width=t)
    k = r * 0.7071
    d.line([cx - k, cy - k, cx + k, cy + k], fill=ACCENT, width=t)
    d.line([cx - k, cy + k, cx + k, cy - k], fill=ACCENT, width=t)
    y = cy + r + u * 0.08
    y = centered(d, y, sid, font(int(u * 0.11), True), (255, 255, 255), w)
    for line in textwrap.wrap(title, 26, break_on_hyphens=False):
        y = centered(d, y, line, font(int(u * 0.055), True), (235, 235, 235), w)
    y += u * 0.02
    y = centered(d, y, missing.upper(), font(int(u * 0.042), True), ACCENT, w)
    if say:
        y += u * 0.04
        for line in textwrap.wrap(f'„{say}”', 38, break_on_hyphens=False)[:6]:
            y = centered(d, y, line, font(int(u * 0.04)), MUTED, w)
    im.save(out)


def label(out, sid, title):
    f = font(30, True)
    text = f'{sid} · {title}'
    box = ImageDraw.Draw(Image.new('RGBA', (1, 1))).textbbox((0, 0), text, font=f)
    im = Image.new('RGBA', (box[2] - box[0] + 36, box[3] - box[1] + 26), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([0, 0, im.width - 1, im.height - 1], radius=im.height // 2, fill=(0, 0, 0, 150))
    d.text((18 - box[0], 13 - box[1]), text, font=f, fill=(255, 255, 255, 255))
    im.save(out)


def caption(out, w, h, text):
    im = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    f = font(int(w * 0.064), 'heavy')
    space = d.textlength(' ', font=f)
    lines, cur, width = [], [], 0
    for word in text.split():
        ww = text_len(d, word, f)
        if cur and width + space + ww > w * 0.78:
            lines.append((cur, width)); cur, width = [], 0
        width = width + (space if cur else 0) + ww
        cur.append((word, ww))
    if cur:
        lines.append((cur, width))
    asc, desc = f.getmetrics()
    lh = int((asc + desc) * 1.15)
    total = lh * len(lines)
    pad = int(w * 0.035)
    # Bottom-anchored just above the pip inset (its top is at ~60 % of the height), so extra lines grow upward.
    top = int(h * 0.575 - total - pad * 0.5)
    maxw = max(lw for _, lw in lines)
    d.rounded_rectangle([(w - maxw) / 2 - pad, top - pad * 0.7, (w + maxw) / 2 + pad, top + total + pad * 0.5], radius=int(pad * 1.2), fill=(20, 22, 23, 215))
    for i, (words, lw) in enumerate(lines):
        x = (w - lw) / 2
        for word, ww in words:
            key = bool(re.search(r'\w\.[a-z]{2,}\b', word)) or (sum(c.isalpha() for c in word) > 2 and word.upper() == word)
            draw_text(d, (x, top + i * lh), word, f, ACCENT + (255,) if key else (255, 255, 255, 255))
            x += ww + space
    im.save(out)


if __name__ == '__main__':
    mode, out, *rest = sys.argv[1:]
    if mode == 'card':
        w, h, sid, title, missing, *say = rest
        card(out, int(w), int(h), sid, title, missing, say[0] if say else '')
    elif mode == 'caption':
        w, h, text = rest
        caption(out, int(w), int(h), text)
    elif mode == 'label':
        label(out, *rest)
    else:
        sys.exit(f'unknown mode {mode}')
