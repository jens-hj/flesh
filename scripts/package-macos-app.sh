#!/usr/bin/env bash
# Packages FLESH.app for macOS (Apple Silicon arm64) from compiled Blood native binaries.
# Usage: ./scripts/package-macos-app.sh <flesh-desktop-bin> <flesh-daemon-bin> <web-root> <out-dir> [version]
set -euo pipefail

DESKTOP_BIN="${1:?flesh-desktop binary required}"
DAEMON_BIN="${2:?flesh-daemon binary required}"
WEB_ROOT="${3:?apps/web directory required}"
OUT_DIR="${4:?output directory required}"
VERSION="${5:-0.1.0}"

APP_DIR="$OUT_DIR/FLESH.app"
CONTENTS="$APP_DIR/Contents"
MACOS_DIR="$CONTENTS/MacOS"
RES_DIR="$CONTENTS/Resources"

rm -rf "$APP_DIR"
mkdir -p "$MACOS_DIR" "$RES_DIR/web" "$RES_DIR/fonts"

cp "$DESKTOP_BIN" "$MACOS_DIR/flesh-desktop"
cp "$DAEMON_BIN" "$MACOS_DIR/flesh-daemon"
chmod +x "$MACOS_DIR/flesh-desktop" "$MACOS_DIR/flesh-daemon"

# Bundle web UI assets (so local flesh-daemon also serves Tailscale mobile/web UI cleanly)
cp -R "$WEB_ROOT"/. "$RES_DIR/web/"
# Bundle peer scripts and the browser sidecar the daemon resolves next to join.sh
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$RES_DIR/web/scripts"
for s in join.sh leave.sh flesh-node.mjs flesh-browser-sidecar.mjs; do
  if [ -f "$SCRIPT_DIR/$s" ]; then
    cp "$SCRIPT_DIR/$s" "$RES_DIR/web/scripts/$s"
  fi
done
# Bundle native static OTF/TTF fonts for CoreText/Metal desktop rendering (preferred over WOFF2)
DESKTOP_FONTS_DIR="$SCRIPT_DIR/../apps/desktop/fonts"
if [ -d "$DESKTOP_FONTS_DIR" ]; then
  cp -R "$DESKTOP_FONTS_DIR"/. "$RES_DIR/fonts/"
elif [ -d "$WEB_ROOT/fonts" ]; then
  cp -R "$WEB_ROOT/fonts"/. "$RES_DIR/fonts/"
fi

# Generate crisp 1024x1024 FLESH.icns from the exact 14x14 Wet Pool dot-matrix icon on #0B0A0B squircle
ICONSET="$OUT_DIR/FLESH.iconset"
rm -rf "$ICONSET"
mkdir -p "$ICONSET"

python3 - "$ICONSET" <<'PY'
import os, sys, zlib, struct, math

iconset = sys.argv[1]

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
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xffffffff)
    raw = bytearray()
    stride = w * 4
    for y in range(h):
        raw.append(0)
        raw.extend(rgba[y * stride:(y + 1) * stride])
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(raw), 6)) + chunk(b"IEND", b"")
    with open(path, "wb") as f:
        f.write(png)

def render_icon(size):
    buf = bytearray(size * size * 4)
    # macOS icon safe inset (~10% margin) + rounded squircle (#0B0A0B + subtle crimson glow + 1px hairline border)
    pad = size * 0.095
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
            # Subtle arterial upwelling glow behind bottom-center of emblem
            gx = (px - size * 0.50) / (bw * 0.55)
            gy = (py - size * 0.62) / (bw * 0.50)
            glow = math.exp(-(gx * gx + gy * gy) * 2.1)
            r = 11.0 + 28.0 * glow
            g = 10.0 + 3.0 * glow
            b = 11.0 + 7.0 * glow
            # Subtle outer 1.5px hairline border
            if -1.6 <= dist <= 0.4:
                r = r * 0.55 + 48.0 * 0.45
                g = g * 0.55 + 38.0 * 0.45
                b = b * 0.55 + 41.0 * 0.45
            idx = (y * size + x) * 4
            buf[idx] = int(min(255, r))
            buf[idx + 1] = int(min(255, g))
            buf[idx + 2] = int(min(255, b))
            buf[idx + 3] = int(cov * 255.0 + 0.5)

    # Paint 14x14 dot-matrix emblem centered inside the squircle
    inner = bw * 0.72
    ox = (size - inner) * 0.5
    oy = (size - inner) * 0.5
    scale = inner / 112.0
    dot_r = 3.45 * scale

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

for sz, names in [
    (16, ["icon_16x16.png"]),
    (32, ["icon_16x16@2x.png", "icon_32x32.png"]),
    (64, ["icon_32x32@2x.png"]),
    (128, ["icon_128x128.png"]),
    (256, ["icon_128x128@2x.png", "icon_256x256.png"]),
    (512, ["icon_256x256@2x.png", "icon_512x512.png"]),
    (1024, ["icon_512x512@2x.png"]),
]:
    rgba = render_icon(sz)
    for nm in names:
        write_png(os.path.join(iconset, nm), sz, sz, rgba)
PY

if command -v iconutil >/dev/null 2>&1; then
  iconutil -c icns "$ICONSET" -o "$RES_DIR/FLESH.icns"
fi
cp "$ICONSET/icon_512x512.png" "$RES_DIR/FLESH.png"
rm -rf "$ICONSET"

cat >"$CONTENTS/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>FLESH</string>
  <key>CFBundleExecutable</key>
  <string>flesh-desktop</string>
  <key>CFBundleIconFile</key>
  <string>FLESH</string>
  <key>CFBundleIdentifier</key>
  <string>sh.flesh.desktop</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>FLESH</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${VERSION}</string>
  <key>CFBundleVersion</key>
  <string>${VERSION}</string>
  <key>LSMinimumSystemVersion</key>
  <string>15.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSSupportsAutomaticGraphicsSwitching</key>
  <true/>
  <key>CFBundleURLTypes</key>
  <array>
    <dict>
      <key>CFBundleURLName</key>
      <string>FLESH Peer Pairing URI</string>
      <key>CFBundleURLSchemes</key>
      <array>
        <string>flesh-pair</string>
      </array>
    </dict>
  </array>
</dict>
</plist>
EOF

if command -v codesign >/dev/null 2>&1; then
  codesign --force --deep --sign - "$APP_DIR"
fi

echo "Packaged $APP_DIR (version $VERSION)"
