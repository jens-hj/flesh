#!/usr/bin/env sh
# FLESH One-Line Installer (macOS Apple Silicon & Linux x86_64)
# Usage:
#   curl -fsSL https://flesh.sh/install.sh | sh
#   curl -fsSL https://flesh.sh/install.sh | sh -s -- 'flesh-pair://v1/...'
#   FLESH_VERSION=0.1.0 curl -fsSL https://flesh.sh/install.sh | sh
set -eu

REPO="${FLESH_REPO:-jens-hj/flesh}"
FLESH_HOME="${FLESH_HOME:-$HOME/.flesh}"
BIN_DIR="${FLESH_BIN_DIR:-$HOME/.local/bin}"
PORT="${FLESH_PORT:-8787}"
PAIR_URI=""
SERVER_URL=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    flesh-pair://*)
      PAIR_URI="$1"
      shift
      ;;
    --server)
      SERVER_URL="${2:-}"
      shift 2
      ;;
    --version)
      FLESH_VERSION="${2:-}"
      shift 2
      ;;
    *)
      shift
      ;;
  esac
done

say() { printf '\033[1;37m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33mwarn:\033[0m %s\n' "$*" >&2; }
die() { printf '\033[1;31merror:\033[0m %s\n' "$*" >&2; exit 1; }

OS="$(uname -s)"
ARCH="$(uname -m)"

case "${OS}/${ARCH}" in
  Darwin/arm64)
    TARGET="macos-arm64"
    ;;
  Linux/x86_64)
    TARGET="linux-x86_64"
    ;;
  Darwin/x86_64)
    die "FLESH native macOS binaries require Apple Silicon (arm64). On Intel Macs, link as a zero-build Node peer: curl -fsSL https://<host>:8787/join.sh | sh -s -- 'flesh-pair://v1/...'"
    ;;
  *)
    die "Unsupported platform: ${OS}/${ARCH} (currently supported: macOS arm64, Linux x86_64)"
    ;;
esac

command -v curl >/dev/null 2>&1 || die "curl is required"
command -v tar >/dev/null 2>&1 || die "tar is required"

# Resolve latest release version from GitHub Releases unless pinned via FLESH_VERSION
VER="${FLESH_VERSION:-}"
if [ -z "$VER" ]; then
  say "Resolving latest FLESH release from github.com/${REPO}..."
  TAG="$(curl -fsSL "https://api.github.com/repos/${REPO}/releases/latest" \
    | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' \
    | head -n 1 || true)"
  [ -n "$TAG" ] || die "Could not determine latest release for ${REPO}. Check https://github.com/${REPO}/releases"
  VER="${TAG#v}"
fi

TAG="v${VER}"
ARCHIVE="flesh-${VER}-${TARGET}.tar.gz"
BASE_URL="https://github.com/${REPO}/releases/download/${TAG}"

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/flesh-install.XXXXXX")"
cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT

say "Downloading FLESH ${TAG} (${TARGET})..."
curl -fsSL "${BASE_URL}/${ARCHIVE}" -o "${TMP_DIR}/${ARCHIVE}" \
  || die "Failed to download ${BASE_URL}/${ARCHIVE}"
curl -fsSL "${BASE_URL}/SHA256SUMS.txt" -o "${TMP_DIR}/SHA256SUMS.txt" \
  || die "Failed to download SHA256SUMS.txt"

say "Verifying SHA-256 checksum..."
(
  cd "$TMP_DIR"
  grep "  ${ARCHIVE}\$" SHA256SUMS.txt > check.sha256 || die "Checksum entry missing for ${ARCHIVE}"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum -c check.sha256 >/dev/null
  else
    shasum -a 256 -c check.sha256 >/dev/null
  fi
)

mkdir -p "$TMP_DIR/extract" "$BIN_DIR" "$FLESH_HOME/bin" "$HOME/.cache/flesh" "$HOME/.config/flesh"
tar -xzf "${TMP_DIR}/${ARCHIVE}" -C "$TMP_DIR/extract"

if [ "$OS" = "Darwin" ]; then
  APP_DST="/Applications/FLESH.app"
  if [ ! -w "/Applications" ]; then
    mkdir -p "$HOME/Applications"
    APP_DST="$HOME/Applications/FLESH.app"
  fi
  say "Installing native Metal GPU app to ${APP_DST}..."
  rm -rf "$APP_DST"
  mv "$TMP_DIR/extract/FLESH.app" "$APP_DST"
  # Remove quarantine attribute if present so ad-hoc signed app opens cleanly from Dock/Spotlight
  xattr -dr com.apple.quarantine "$APP_DST" >/dev/null 2>&1 || true

  install -m 755 "$TMP_DIR/extract/flesh" "$BIN_DIR/flesh"
  ln -sfn "$APP_DST/Contents/MacOS/flesh-daemon" "$BIN_DIR/flesh-daemon"
  ln -sfn "$APP_DST/Contents/MacOS/flesh-desktop" "$BIN_DIR/flesh-desktop"

  # Register persistent background macOS LaunchAgent for flesh-daemon
  PLIST_DIR="$HOME/Library/LaunchAgents"
  PLIST="$PLIST_DIR/sh.flesh.daemon.plist"
  mkdir -p "$PLIST_DIR"
  FULL_PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$HOME/.cargo/bin:$HOME/.bun/bin:$HOME/.npm-global/bin:$HOME/.blood/bin:/Applications/Tailscale.app/Contents/MacOS:/usr/bin:/bin:/usr/sbin:/sbin"
  cat >"$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>sh.flesh.daemon</string>
  <key>ProgramArguments</key>
  <array>
    <string>${APP_DST}/Contents/MacOS/flesh-daemon</string>
    <string>--port</string><string>${PORT}</string>
    <string>--web-root</string><string>${APP_DST}/Contents/Resources/web</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>${FULL_PATH}</string>
    <key>HOME</key><string>${HOME}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${HOME}/.cache/flesh/daemon.log</string>
  <key>StandardErrorPath</key><string>${HOME}/.cache/flesh/daemon.log</string>
</dict>
</plist>
EOF
  UID_NUM="$(id -u)"
  launchctl bootout "gui/${UID_NUM}/sh.flesh.daemon" >/dev/null 2>&1 || true
  launchctl bootstrap "gui/${UID_NUM}" "$PLIST" >/dev/null 2>&1 || true
  say "Started macOS LaunchAgent (sh.flesh.daemon)"
else
  say "Installing FLESH binaries into ${FLESH_HOME} and ${BIN_DIR}..."
  rm -rf "$FLESH_HOME/web"
  cp -R "$TMP_DIR/extract/web" "$FLESH_HOME/web"
  cp "$TMP_DIR/extract/icon.svg" "$FLESH_HOME/icon.svg"
  install -m 755 "$TMP_DIR/extract/bin/flesh-daemon" "$FLESH_HOME/bin/flesh-daemon"
  install -m 755 "$TMP_DIR/extract/bin/flesh" "$BIN_DIR/flesh"
  ln -sfn "$FLESH_HOME/bin/flesh-daemon" "$BIN_DIR/flesh-daemon"

  if [ -x "$TMP_DIR/extract/bin/flesh-desktop" ]; then
    install -m 755 "$TMP_DIR/extract/bin/flesh-desktop" "$FLESH_HOME/bin/flesh-desktop"
    ln -sfn "$FLESH_HOME/bin/flesh-desktop" "$BIN_DIR/flesh-desktop"
  fi

  # Always install Linux XDG desktop entry + hicolor icons so launchers (Vicinae, Rofi, GNOME, KDE) find FLESH
  mkdir -p "$HOME/.local/share/applications" "$HOME/.local/share/icons/hicolor/scalable/apps" "$HOME/.local/share/icons/hicolor/512x512/apps"
  cp "$FLESH_HOME/icon.svg" "$HOME/.local/share/icons/hicolor/scalable/apps/flesh.svg"
  if [ -f "$FLESH_HOME/web/icons/icon-512.png" ]; then
    cp "$FLESH_HOME/web/icons/icon-512.png" "$HOME/.local/share/icons/hicolor/512x512/apps/flesh.png"
  fi
  cat >"$HOME/.local/share/applications/flesh.desktop" <<EOF
[Desktop Entry]
Name=FLESH
GenericName=Agent Orchestrator
Comment=Dynamic Multi-Device Agent Orchestrator
Exec=${BIN_DIR}/flesh %u
Icon=${FLESH_HOME}/icon.svg
Terminal=false
Type=Application
Categories=Development;Utility;
Keywords=ai;agent;orchestrator;claude;codex;flesh;
MimeType=x-scheme-handler/flesh-pair;
StartupWMClass=flesh-desktop
EOF
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$HOME/.local/share/applications" >/dev/null 2>&1 || true

  if command -v systemctl >/dev/null 2>&1; then
    UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
    mkdir -p "$UNIT_DIR"
    cat >"$UNIT_DIR/flesh-daemon.service" <<EOF
[Unit]
Description=FLESH Dynamic Agent Orchestrator Daemon
After=network-online.target

[Service]
Type=simple
Environment=HOME=${HOME}
Environment=PATH=${HOME}/.local/bin:${HOME}/.cargo/bin:${HOME}/.bun/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=${FLESH_HOME}/bin/flesh-daemon --port ${PORT} --web-root ${FLESH_HOME}/web
Restart=on-failure
RestartSec=1

[Install]
WantedBy=default.target
EOF
    systemctl --user daemon-reload >/dev/null 2>&1 || true
    systemctl --user enable flesh-daemon.service >/dev/null 2>&1 || true
    systemctl --user restart flesh-daemon.service >/dev/null 2>&1 || true
    say "Started Linux systemd user service (flesh-daemon.service)"
  fi
fi

# Save remote server preference if requested
if [ -n "$SERVER_URL" ]; then
  printf '{"server_url":"%s"}\n' "$SERVER_URL" > "$HOME/.config/flesh/desktop.json"
fi

# Optionally expose over Tailscale HTTPS :8787 (tailnet-only, zero port forwarding)
TS_BIN="$(command -v tailscale 2>/dev/null || true)"
if [ -z "$TS_BIN" ] && [ -x "/Applications/Tailscale.app/Contents/MacOS/Tailscale" ]; then
  TS_BIN="/Applications/Tailscale.app/Contents/MacOS/Tailscale"
fi
if [ -n "$TS_BIN" ]; then
  "$TS_BIN" serve --bg --https="$PORT" "http://127.0.0.1:$PORT" >/dev/null 2>&1 || true
fi

# Wait briefly for local daemon health
i=0
while [ "$i" -lt 20 ]; do
  if curl -sf "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
    break
  fi
  sleep 0.15
  i=$((i + 1))
done

# Auto-join existing FLESH Ed25519 mesh cluster if pairing URI was passed
if [ -n "$PAIR_URI" ]; then
  say "Joining FLESH Ed25519 mesh cluster..."
  curl -sfX POST "http://127.0.0.1:${PORT}/api/mesh/join" \
    -H 'Content-Type: application/json' \
    -d "{\"uri\":\"${PAIR_URI}\"}" >/dev/null \
    && say "Linked cleanly into cluster!" \
    || warn "Mesh join deferred — run: flesh join '${PAIR_URI}'"
fi

# Ensure ~/.local/bin is mentioned if not on PATH
case ":${PATH}:" in
  *":${BIN_DIR}:"*) PATH_NOTE="" ;;
  *) PATH_NOTE="Add to PATH: export PATH=\"${BIN_DIR}:\$PATH\"" ;;
esac

echo ""
say "FLESH ${TAG} installed!"
if [ "$OS" = "Darwin" ]; then
  echo "  App:      ${APP_DST}  (open from Spotlight, Dock, or run 'flesh')"
else
  echo "  Launch:   flesh"
fi
echo "  Daemon:   http://127.0.0.1:${PORT}"
echo "  Pair:     flesh invite  |  flesh join 'flesh-pair://v1/...'"
if [ -n "$PATH_NOTE" ]; then
  echo "  Note:     ${PATH_NOTE}"
fi
