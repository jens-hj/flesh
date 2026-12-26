#!/usr/bin/env python3
"""Generates deterministic PNG & SVG PWA/Web/Apple icons for FLESH from the exact
14x14 Wet Pool · Bone Ribbing dot-matrix emblem."""
import math
import os
import struct
import sys
import zlib

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB_DIR = os.path.join(REPO_ROOT, "apps", "web")
WEB_ICONS = os.path.join(WEB_DIR, "icons")
SITE_DIR = os.path.join(REPO_ROOT, "site")

# Exact 14x14 Wet Pool · Bone Ribbing dot-matrix points (from site/icon.svg)
GROUPS = [
    ((239, 232, 223, 255), [(84,4),(60,12),(68,12),(76,12),(44,20),(52,20),(60,20),(68,20),(36,28),(44,28),(84,28),(28,36),(36,36),(68,36),(76,36),(28,44),(36,44),(60,44),(68,44),(28,52),(36,52),(52,52),(60,52),(52,60),(60,60),(84,68),(20,92)]),
    ((212, 38, 65, 56), [(92,20),(12,44),(108,60),(92,100),(12,108)]),
    ((214, 145, 155, 255), [(52,28),(44,36),(76,44),(68,52),(36,60),(84,60),(20,68),(28,92)]),
    ((212, 38, 65, 128), [(20,36),(108,52),(36,108)]),
    ((158, 38, 56, 122), [(100,36),(4,60),(108,84),(12,92)]),
    ((212, 38, 65, 255), [(92,44),(12,52),(12,60),(20,60),(28,60),(68,60),(76,60),(92,60),(12,68),(44,68),(52,68),(60,68),(92,68),(100,68),(12,76),(20,76),(84,76),(92,76),(100,76),(20,84),(28,84),(36,84),(68,84),(76,84),(84,84),(36,92),(44,92),(52,92),(108,92)]),
    ((158, 38, 56, 255), [(20,52),(84,52),(100,60),(28,68),(36,68),(108,68),(4,76),(12,84),(52,84),(60,84),(92,84),(60,92),(68,92),(28,100)]),
    ((162, 150, 146, 255), [(44,60)]),
    ((94, 18, 32, 255), [(4,68),(68,68),(76,68),(28,76),(36,76),(60,76),(68,76),(76,76),(108,76),(44,84),(100,84),(76,92),(84,92),(20,100),(36,100),(44,100),(60,100),(76,100)]),
    ((59, 10, 19, 255), [(44,76),(52,76),(92,92),(52,100),(68,100)]),
    ((94, 18, 32, 118), [(68,108)]),
]

def write_png(path, w, h, rgba):
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    raw = bytearray()
    stride = w * 4
    for y in range(h):
        raw.append(0)
        raw.extend(rgba[y * stride:(y + 1) * stride])
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + chunk(b"IEND", b"")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(png)

def render_icon(size, full_bleed=False, inner_frac=0.72):
    buf = bytearray(size * size * 4)
    if full_bleed:
        # Full-bleed opaque #0B0A0B background (for Apple Touch Icon & Android maskable icons)
        for y in range(size):
            py = y + 0.5
            for x in range(size):
                px = x + 0.5
                gx = (px - size * 0.50) / (size * 0.50)
                gy = (py - size * 0.62) / (size * 0.46)
                glow = math.exp(-(gx * gx + gy * gy) * 2.2)
                idx = (y * size + x) * 4
                buf[idx] = int(min(255, 11.0 + 30.0 * glow))
                buf[idx + 1] = int(min(255, 10.0 + 3.0 * glow))
                buf[idx + 2] = int(min(255, 11.0 + 7.5 * glow))
                buf[idx + 3] = 255
        bw = float(size)
    else:
        pad = size * 0.04
        x0, y0 = pad, pad
        bw = size - 2.0 * pad
        rad = bw * 0.225
        cx0, cy0 = x0 + rad, y0 + rad
        cx1, cy1 = x0 + bw - rad, y0 + bw - rad
        for y in range(size):
            py = y + 0.5
            for x in range(size):
                px = x + 0.5
                dx = max(cx0 - px, 0.0, px - cx1)
                dy = max(cy0 - py, 0.0, py - cy1)
                dist = math.hypot(dx, dy) - rad
                if dist > 1.0:
                    continue
                cov = max(0.0, min(1.0, 0.5 - dist))
                gx = (px - size * 0.50) / (bw * 0.52)
                gy = (py - size * 0.62) / (bw * 0.48)
                glow = math.exp(-(gx * gx + gy * gy) * 2.1)
                r = 11.0 + 30.0 * glow
                g = 10.0 + 3.0 * glow
                b = 11.0 + 7.5 * glow
                border_t = max(1.0, size / 256.0 * 1.4)
                if -border_t <= dist <= 0.4:
                    r = r * 0.55 + 52.0 * 0.45
                    g = g * 0.55 + 42.0 * 0.45
                    b = b * 0.55 + 45.0 * 0.45
                idx = (y * size + x) * 4
                buf[idx] = int(min(255, r))
                buf[idx + 1] = int(min(255, g))
                buf[idx + 2] = int(min(255, b))
                buf[idx + 3] = int(cov * 255.0 + 0.5)

    inner = bw * inner_frac
    ox = (size - inner) * 0.5
    oy = (size - inner) * 0.5
    scale = inner / 112.0
    dot_r = 3.5 * scale

    for (cr, cg, cb, ca), pts in GROUPS:
        af = ca / 255.0
        for (vx, vy) in pts:
            dx_c = ox + vx * scale
            dy_c = oy + vy * scale
            ix0 = max(0, int(math.floor(dx_c - dot_r - 1.5)))
            ix1 = min(size - 1, int(math.ceil(dx_c + dot_r + 1.5)))
            iy0 = max(0, int(math.floor(dy_c - dot_r - 1.5)))
            iy1 = min(size - 1, int(math.ceil(dy_c + dot_r + 1.5)))
            for yy in range(iy0, iy1 + 1):
                for xx in range(ix0, ix1 + 1):
                    d = math.hypot((xx + 0.5) - dx_c, (yy + 0.5) - dy_c) - dot_r
                    if d >= 1.0:
                        continue
                    cov = max(0.0, min(1.0, 0.5 - d)) * af
                    if cov <= 0.0:
                        continue
                    idx = (yy * size + xx) * 4
                    da = buf[idx + 3] / 255.0
                    out_a = cov + da * (1.0 - cov)
                    if out_a > 0.0:
                        buf[idx] = int((cr * cov + buf[idx] * da * (1.0 - cov)) / out_a + 0.5)
                        buf[idx + 1] = int((cg * cov + buf[idx + 1] * da * (1.0 - cov)) / out_a + 0.5)
                        buf[idx + 2] = int((cb * cov + buf[idx + 2] * da * (1.0 - cov)) / out_a + 0.5)
                        buf[idx + 3] = int(min(255.0, out_a * 255.0 + 0.5))
    return buf

def main():
    os.makedirs(WEB_ICONS, exist_ok=True)
    # Standard PWA + favicon PNGs
    write_png(os.path.join(WEB_ICONS, "favicon-32.png"), 32, 32, render_icon(32, full_bleed=False, inner_frac=0.76))
    write_png(os.path.join(WEB_ICONS, "icon-192.png"), 192, 192, render_icon(192, full_bleed=False, inner_frac=0.74))
    write_png(os.path.join(WEB_ICONS, "icon-512.png"), 512, 512, render_icon(512, full_bleed=False, inner_frac=0.74))
    # Maskable PWA icon (full-bleed #0B0A0B + 20% safe inset so circular/squircle OS masks never crop the emblem)
    write_png(os.path.join(WEB_ICONS, "icon-maskable-512.png"), 512, 512, render_icon(512, full_bleed=True, inner_frac=0.60))
    # Apple Touch Icon (180x180 full-bleed #0B0A0B — iOS & macOS Safari apply their own squircle mask)
    apple_180 = render_icon(180, full_bleed=True, inner_frac=0.68)
    write_png(os.path.join(WEB_ICONS, "apple-touch-icon.png"), 180, 180, apple_180)
    # Copy SVG favicon into apps/web/favicon.svg from site/icon.svg
    src_svg = os.path.join(SITE_DIR, "icon.svg")
    if os.path.isfile(src_svg):
        with open(src_svg, "rb") as f:
            data = f.read()
        with open(os.path.join(WEB_DIR, "favicon.svg"), "wb") as f:
            f.write(data)
    print("Generated FLESH PWA & Web icons in", WEB_ICONS)

if __name__ == "__main__":
    main()
